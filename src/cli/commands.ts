import { parseArgs } from "node:util";
import type { CliRefusal } from "./codes";
import { CLI_BIN } from "./names";

type FlagSpec = { type: "string" | "boolean"; multiple?: true; values?: readonly string[] };

export type CommandName = "create" | "add" | "dev" | "build" | "publish" | "upgrade";

export const COMMANDS: Record<CommandName, { summary: string; flags: Record<string, FlagSpec> }> = {
  create: {
    summary: "Create a widget project",
    flags: {
      name: { type: "string" },
      description: { type: "string" },
      scope: { type: "string" },
      yes: { type: "boolean" },
    },
  },
  add: {
    summary: "Add a widget to the project",
    flags: { name: { type: "string" }, description: { type: "string" } },
  },
  dev: {
    summary:
      "Rebuild on every save; --dash uploads to a running dashboard, --png renders example images",
    flags: {
      name: { type: "string", multiple: true },
      dash: { type: "string" },
      "re-auth": { type: "boolean" },
      png: { type: "boolean" },
      sizes: { type: "string" },
      theme: { type: "string" },
      example: { type: "string" },
      at: { type: "string" },
      config: { type: "string" },
      service: { type: "string", multiple: true },
      click: { type: "string" },
      eval: { type: "string" },
      sheet: { type: "string" },
      isolate: { type: "boolean" },
    },
  },
  build: {
    summary: "Typecheck, build and check widgets into dist/<widget>/",
    flags: { name: { type: "string", multiple: true }, json: { type: "boolean" } },
  },
  publish: {
    summary: "Build and publish a widget to the Hub",
    flags: {
      name: { type: "string" },
      scope: { type: "string" },
      bump: { type: "string", values: ["patch", "minor", "major"] },
      hub: { type: "string" },
      "re-auth": { type: "boolean" },
      "min-sdk": { type: "string" },
      "allow-prerelease-dash": { type: "boolean" },
      notes: { type: "string" },
      "notes-file": { type: "string" },
      json: { type: "boolean" },
    },
  },
  upgrade: {
    summary: "Move the project onto the newest widget SDK",
    flags: {
      to: { type: "string" },
      dry: { type: "boolean" },
      json: { type: "boolean" },
      "allow-dirty": { type: "boolean" },
    },
  },
};

export const RETIRED: Record<string, string> = {
  connect: "dev --dash <url>",
  validate: "build",
  info: "build",
  login: "publish --re-auth",
  migrate: "upgrade",
};

export const MOVED: Record<string, CommandName> = { preview: "dev" };

export type ParsedCommand =
  | { ok: true; command: CommandName | "help" | "version"; flags: Record<string, unknown> }
  | { ok: false; refusal: CliRefusal };

const isCommand = (name: string): name is CommandName => Object.hasOwn(COMMANDS, name);

function refuse(refusal: CliRefusal): ParsedCommand {
  return { ok: false, refusal };
}

function orList(values: readonly string[]): string {
  return values.length < 2
    ? values.join("")
    : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
}

function parseFailure(command: string, err: unknown): ParsedCommand {
  const text = err instanceof Error ? err.message : String(err);
  const unknown = text.match(/Unknown option '(-[^']+)'/);
  if (unknown) {
    return refuse({
      code: "unknown_flag",
      message: `${command} takes no ${unknown[1]}.`,
      next: `Run ${CLI_BIN} help`,
    });
  }
  const flag = text.match(/Option '(?:-\w, )?(--[\w-]+)/)?.[1];
  return refuse({
    code: "flag_value_refused",
    message: flag ? `${flag} needs a value.` : text,
    next: `Run ${CLI_BIN} help`,
  });
}

function refusedName(name: string): ParsedCommand | undefined {
  if (Object.hasOwn(RETIRED, name)) {
    return refuse({
      code: "command_retired",
      message: `${name} is retired.`,
      next: `bun widget ${RETIRED[name]}`,
    });
  }
  if (Object.hasOwn(MOVED, name)) {
    return refuse({
      code: "command_moved",
      message: `${name} is part of ${MOVED[name]}.`,
      next: `Run bun widget ${MOVED[name]}`,
    });
  }
  return undefined;
}

function refusedFlagValue(name: CommandName, parsed: ReturnType<typeof parseArgs>) {
  const spec = COMMANDS[name];
  for (const [flag, flagSpec] of Object.entries(spec.flags)) {
    const given = parsed.values[flag];
    if (!flagSpec.values || typeof given !== "string" || flagSpec.values.includes(given)) continue;
    return refuse({
      code: "flag_value_refused",
      message: `--${flag} takes ${orList(flagSpec.values)}.`,
      next: `bun widget ${name} --${flag} ${flagSpec.values[0]}`,
    });
  }
  return undefined;
}

export function parseCommand(argv: string[]): ParsedCommand {
  if (argv.includes("--version")) return { ok: true, command: "version", flags: {} };
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h") || argv[0] === "help") {
    return { ok: true, command: "help", flags: {} };
  }

  const lead = argv[0] === "--dir" ? 2 : argv[0]?.startsWith("--dir=") ? 1 : 0;
  const [name = "", ...afterName] = argv.slice(lead);
  const rest = [...argv.slice(0, lead), ...afterName];
  const refused = refusedName(name);
  if (refused) return refused;
  if (!isCommand(name)) {
    return refuse({
      code: "unknown_command",
      message: `${name} is not a command.`,
      next: `Run ${CLI_BIN} help`,
    });
  }

  const spec = COMMANDS[name];
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      options: { ...spec.flags, dir: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
  } catch (err) {
    return parseFailure(name, err);
  }

  const [first] = parsed.positionals;
  if (first !== undefined) {
    return refuse({
      code: "positional_refused",
      message: `${name} takes flags, not a bare ${first}.`,
      next: `bun widget ${name}${"name" in spec.flags ? ` --name ${first}` : ""}`,
    });
  }

  return refusedFlagValue(name, parsed) ?? { ok: true, command: name, flags: { ...parsed.values } };
}

export function renderHelp(): string {
  const flagText = (flag: string, spec: FlagSpec): string => {
    const value = spec.type === "boolean" ? "" : ` <${spec.values?.join("|") ?? "value"}>`;
    return `--${flag}${value}${spec.multiple ? " (repeatable)" : ""}`;
  };
  const lines = Object.entries(COMMANDS).flatMap(([name, { summary, flags }]) => [
    `  ${name.padEnd(8)}${summary}`,
    ...Object.entries(flags).map(([flag, spec]) => `          ${flagText(flag, spec)}`),
  ]);
  return [
    `${CLI_BIN} [--dir <path>] <command> [flags]`,
    "",
    "Commands:",
    ...lines,
    "",
    "Every command takes --dir <path>, --help and --version.",
    "A project with several widgets names one with --name <widget>.",
  ].join("\n");
}
