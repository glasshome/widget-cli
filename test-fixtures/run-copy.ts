import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { SCAFFOLD_PINS } from "../src/scaffold/render";

const FIXTURES = import.meta.dir;
const RUNS = join(FIXTURES, ".runs");
const SUFFIX = ".fixture";

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Removes every copy but those of test processes still running. */
export function sweepRuns(runs: string): void {
  if (!existsSync(runs)) return;
  for (const entry of readdirSync(runs)) {
    const pid = Number(entry);
    if (Number.isInteger(pid) && running(pid)) continue;
    rmSync(join(runs, entry), { recursive: true, force: true });
  }
}

sweepRuns(RUNS);

export function newRun(prefix: string): string {
  const dir = join(RUNS, String(process.pid), `${prefix}-${crypto.randomUUID().slice(0, 8)}`);
  mkdirSync(dirname(dir), { recursive: true });
  return dir;
}

function stripSuffix(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) stripSuffix(path);
    else if (entry.name.endsWith(SUFFIX)) renameSync(path, path.slice(0, -SUFFIX.length));
  }
}

export function runCopy(name: string): string {
  const dir = newRun(name);
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  stripSuffix(dir);
  return dir;
}

export function setPackageName(dir: string, name: string): void {
  const path = join(dir, "package.json");
  const json = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...json, name }));
}

export function copyWidget(dir: string, from: string, to: string): void {
  cpSync(join(dir, "src", from), join(dir, "src", to), { recursive: true });
}

const BIN = join(FIXTURES, "../bin/cli.ts");

export function cli(dir: string, argv: string[]) {
  return Bun.spawnSync(["bun", BIN, ...argv], {
    cwd: dir,
    env: { ...process.env, HOME: join(tmpdir(), "glasshome-cli-home"), CI: "1" },
    stdin: "ignore",
  });
}

export function addMessagesKey(
  dir: string,
  widget: string,
  messages: Record<string, string>,
): void {
  const path = join(dir, "src", widget, "index.tsx");
  const source = readFileSync(path, "utf8");
  writeFileSync(
    path,
    source.replace("defineWidget({", `defineWidget({ messages: ${JSON.stringify(messages)},`),
  );
}

const PIN_TOKENS: Readonly<Record<string, string>> = {
  "{{sdk}}": SCAFFOLD_PINS["@glasshome/widget-sdk"] ?? "",
  "{{cli}}": SCAFFOLD_PINS["@glasshome/widget-cli"] ?? "",
  "{{solid}}": SCAFFOLD_PINS["solid-js"] ?? "",
  "{{web}}": SCAFFOLD_PINS["@solidjs/web"] ?? "",
  "{{typescript}}": SCAFFOLD_PINS.typescript ?? "",
};

const DEFAULT_PACKAGE = JSON.stringify({
  name: "f",
  devDependencies: { "@glasshome/widget-sdk": SCAFFOLD_PINS["@glasshome/widget-sdk"] },
});
export const DEFAULT_TSCONFIG = JSON.stringify({
  extends: "@glasshome/widget-sdk/tsconfig",
  include: ["src"],
});
const DEFAULTS: Readonly<Record<string, string>> = {
  "package.json": DEFAULT_PACKAGE,
  "tsconfig.json": DEFAULT_TSCONFIG,
};

function withPins(text: string): string {
  return Object.entries(PIN_TOKENS).reduce((out, [token, pin]) => out.replaceAll(token, pin), text);
}

function listFiles(dir: string, base: string = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path, base) : [relative(base, path)];
  });
}

export function fixtureRun(dir: string): string {
  const run = newRun("fixture");
  cpSync(dir, run, { recursive: true });
  stripSuffix(run);
  for (const file of listFiles(run).filter((path) => path.endsWith(".json"))) {
    writeFileSync(join(run, file), withPins(readFileSync(join(run, file), "utf8")));
  }
  for (const [name, text] of Object.entries(DEFAULTS)) {
    if (!existsSync(join(run, name))) writeFileSync(join(run, name), text);
  }
  return run;
}

export function treeText(dir: string): Record<string, string> {
  const entries = listFiles(dir)
    .map((path): [string, string] => {
      const text = withPins(readFileSync(join(dir, path), "utf8"));
      return [
        path
          .split(sep)
          .join("/")
          .replace(/\.fixture$/, ""),
        text,
      ];
    })
    .filter(([path, text]) => DEFAULTS[path] !== text);
  return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)));
}

// A commit's detached auto maintenance holds a lock file that a copy of the repo can race.
export function fixtureGit(dir: string, ...args: string[]) {
  return Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "maintenance.auto=false",
      ...args,
    ],
    { cwd: dir },
  );
}

export function gitCopy(name: string): string {
  const dir = runCopy(name);
  fixtureGit(dir, "init", "-q");
  fixtureGit(dir, "add", ".");
  fixtureGit(dir, "commit", "-q", "-m", "fixture");
  return dir;
}
