import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Clock } from "@glasshome/widget-contract/clock";
import { confirm, isCancel, log, select } from "@clack/prompts";
import {
  formatSchemaError,
  PublishRequestSchema,
  WIDGET_FIELD_LIMITS,
} from "@glasshome/widget-contract";
import { type BuiltWidget, runBuild } from "../build/run-build";
import { widgetDistPaths } from "../build/vite/dist-layout";
import type { CliRefusal } from "../cli/codes";
import { requireFlag } from "../cli/flags";
import { packageName, scopeOf } from "../cli/project";
import { type CommandResult, exitCode } from "../cli/report";
import {
  clearHostToken,
  clearToken,
  hasLegacyLogin,
  resolveHub,
  storedHubUrl,
  extractHost,
  getToken,
  loginToHub,
  renewHubToken,
  renewingCaller,
} from "../utils/auth";
import { confirmPublish, type PublishRequest, requestPublish, uploadToR2 } from "../utils/hub-api";
import { HubTimeout } from "../utils/hub-fetch";
import { hubRefusal } from "../utils/hub-refusal";
import { lintSource } from "../utils/lint-source";
import { discoverWidgets } from "../utils/manifest";
import { settleSdkFloor } from "../utils/sdk-floor";
import {
  entries,
  missingSidecarSupport,
  refusedSidecars,
  type SidecarEntry,
  uploadSidecars,
  walkSidecars,
} from "../utils/sidecars";
import { enforceCliVersion } from "../utils/version";

const BUMPS = ["patch", "minor", "major"] as const;
type Bump = (typeof BUMPS)[number];

export interface PublishOptions {
  hub?: string;
  name?: string;
  bump?: string;
  scope?: string;
  minSdk?: string;
  allowPrereleaseDash?: boolean;
  reAuth?: boolean;
  notes?: string;
  notesFile?: string;
}

export interface PublishDeps {
  isTTY: boolean;
  clock?: Clock;
  say: (line: string) => void;
  login: (hubUrl: string) => Promise<void>;
  storedHub: () => string | undefined;
  legacyLogin: () => boolean;
  storedToken: (hubUrl: string) => Promise<string | null>;
  renewToken: (hubUrl: string) => Promise<string | null>;
  forgetLogin: (hubUrl: string) => void;
  chooseBump: () => Promise<string | null>;
  confirm: (message: string) => Promise<boolean>;
}

const terminalDeps = (): PublishDeps => ({
  isTTY: process.stdin.isTTY === true,
  say: (line) => log.info(line),
  login: loginToHub,
  storedHub: storedHubUrl,
  legacyLogin: hasLegacyLogin,
  storedToken: getToken,
  renewToken: renewHubToken,
  forgetLogin: (hubUrl) => {
    clearToken();
    clearHostToken(extractHost(hubUrl));
  },
  chooseBump: async () => {
    const choice = await select({
      message: "Version bump?",
      options: BUMPS.map((value) => ({ value, label: value })),
    });
    return isCancel(choice) ? null : choice;
  },
  confirm: async (message) => {
    const answer = await confirm({ message, initialValue: false });
    return !isCancel(answer) && answer;
  },
});

type Step<T> = { ok: true; value: T } | { ok: false; refusal: CliRefusal };

const stop = (refusal: CliRefusal): { ok: false; refusal: CliRefusal } => ({ ok: false, refusal });

function resolveName(cwd: string, name: string | undefined): Step<string> {
  const widgets = discoverWidgets(cwd);
  if (name !== undefined) {
    if (widgets.includes(name)) return { ok: true, value: name };
    const message = `No widget named ${name}. Available: ${widgets.join(", ") || "none"}.`;
    return stop({ code: "widget_not_found", message });
  }
  const [only] = widgets;
  if (widgets.length === 1 && only !== undefined) return { ok: true, value: only };
  if (widgets.length === 0)
    return stop({ code: "no_widgets", message: "This project holds no widgets." });
  return stop({
    code: "name_required",
    message: `This project holds ${widgets.length} widgets: ${widgets.join(", ")}.`,
    next: "Pass --name <widget>",
  });
}

function resolveScope(cwd: string, scope: string | undefined): Step<string> {
  const found = scope ?? scopeOf(packageName(cwd) ?? "");
  if (found) return { ok: true, value: found };
  return stop({
    code: "missing_scope",
    message: "This package has no scope and --scope is not set.",
    next: "Name the package @<scope>/<name>, or pass --scope <scope>",
  });
}

async function resolveBump(value: string | undefined, deps: PublishDeps): Promise<Step<Bump>> {
  const missing = requireFlag("--bump", value, deps.isTTY);
  if (missing) return stop(missing);
  const chosen = value ?? (await deps.chooseBump());
  if (chosen === null) return stop({ code: "publish_cancelled", message: "Publish cancelled." });
  const bump = BUMPS.find((candidate) => candidate === chosen);
  if (bump) return { ok: true, value: bump };
  return stop({
    code: "invalid_bump",
    message: `--bump ${chosen} is not a bump.`,
    next: `Pass one of ${BUMPS.join(", ")}`,
  });
}

function readNotes(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function resolveNotes({ notes, notesFile }: PublishOptions): Step<string | undefined> {
  const refuse = (message: string) => stop({ code: "flag_value_refused", message });
  if (notes !== undefined && notesFile !== undefined) {
    return refuse("--notes and --notes-file both name the release notes.");
  }
  const given = notesFile === undefined ? notes : readNotes(notesFile);
  if (given === null) return refuse(`--notes-file cannot read ${notesFile}.`);
  const parsed = PublishRequestSchema.shape.releaseNotes.safeParse(given);
  if (parsed.success) return { ok: true, value: parsed.data };
  return refuse(`Release notes run from 1 to ${WIDGET_FIELD_LIMITS.releaseNotes} characters.`);
}

const timeoutRefusal = (err: HubTimeout): CliRefusal => ({
  code: "hub_timeout",
  message: err.message,
  next: "Try again, or check the Hub's status",
});

function failure(err: unknown): CliRefusal {
  if (err instanceof HubTimeout) return timeoutRefusal(err);
  const message = err instanceof Error ? err.message : String(err);
  if (!(err instanceof Error) || !("status" in err) || typeof err.status !== "number") {
    return { code: "hub_refused", message };
  }
  if (err.status === 401) return { code: "auth_failed", message };
  return hubRefusal(err.status, "body" in err ? err.body : undefined);
}

async function authenticate(hubUrl: string, options: PublishOptions, deps: PublishDeps) {
  if (options.reAuth) deps.forgetLogin(hubUrl);
  else if (deps.legacyLogin()) {
    return stop({
      code: "legacy_login",
      message: "Your stored login is in a format this CLI no longer reads.",
      next: "Run `glasshome-widget publish --re-auth` to log in again",
    });
  }
  const stored = await deps.storedToken(hubUrl);
  if (stored) return { ok: true, value: stored } as const;
  deps.say("Not logged in to the Hub, starting login");
  try {
    await deps.login(hubUrl);
  } catch (err) {
    return stop({
      code: "auth_failed",
      message: err instanceof Error ? err.message : "Login failed.",
    });
  }
  const token = await deps.storedToken(hubUrl);
  if (token) return { ok: true, value: token } as const;
  return stop({ code: "auth_failed", message: "Authentication failed." });
}

const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const entryOf = (path: string, data: Buffer): SidecarEntry => ({
  path,
  sha256: digest(data),
  bytes: data.byteLength,
});

const pathsOf = (built: BuiltWidget) => widgetDistPaths(dirname(built.dir), built.name);

function writeFloor(built: BuiltWidget, floor: string): void {
  const path = pathsOf(built).manifest;
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, `${JSON.stringify({ ...manifest, sdkVersion: floor }, null, 2)}\n`);
}

async function build(
  cwd: string,
  name: string,
): Promise<Step<BuiltWidget> & { items: CommandResult["items"] }> {
  const result = await runBuild(cwd, { only: [name] });
  const items = [...result.items, ...(result.refusal ? [] : lintSource(cwd, [name]))];
  const built = result.widgets[0];
  if (result.refusal) return { ...stop(result.refusal), items };
  if (exitCode({ items }) === 1 || !built) {
    const message = `${name} did not build cleanly.`;
    return { ...stop({ code: "build_failed", message }), items };
  }
  return { ok: true, value: built, items };
}

interface Payload {
  bundle: Buffer;
  sheet: Buffer | null;
  sidecars: ReturnType<typeof walkSidecars>;
}

function payloadOf(built: BuiltWidget): Payload {
  const paths = pathsOf(built);
  return {
    bundle: readFileSync(paths.js),
    sheet: existsSync(paths.css) ? readFileSync(paths.css) : null,
    sidecars: walkSidecars(dirname(built.dir), built.name),
  };
}

function requestOf(
  built: BuiltWidget,
  payload: Payload,
  target: { scope: string; bump: Bump; floor: string; releaseNotes: string | undefined },
): PublishRequest | CliRefusal {
  const { bundle, sheet, sidecars } = payload;
  const refused = refusedSidecars(sidecars);
  if (refused.length > 0) {
    return { code: "invalid_files", message: `Refused sidecar files: ${refused.join(", ")}` };
  }
  const files = [
    entryOf("index.js", bundle),
    ...(sheet && sheet.byteLength > 0 ? [entryOf("index.css", sheet)] : []),
    ...entries(sidecars),
  ];
  const parsed = PublishRequestSchema.safeParse({
    action: "request",
    scope: target.scope,
    name: built.name,
    displayName: built.manifest.name,
    manifest: { ...built.manifest, sdkVersion: target.floor },
    files,
    bump: target.bump,
    releaseNotes: target.releaseNotes,
  });
  return parsed.success
    ? parsed.data
    : { code: "invalid_request", message: formatSchemaError(parsed.error) };
}

async function uploadPayload(
  answer: Awaited<ReturnType<typeof requestPublish>>,
  payload: Payload,
  clock: Clock | undefined,
): Promise<CliRefusal | null> {
  const { bundle, sheet, sidecars } = payload;
  try {
    await uploadToR2(answer.uploadUrl, bundle, undefined, clock);
    if (sheet && sheet.byteLength > 0) {
      if (!answer.cssUploadUrl) throw new Error("the Hub returned no stylesheet upload URL");
      await uploadToR2(answer.cssUploadUrl, sheet, "text/css", clock);
    }
    await uploadSidecars(answer.uploads, sidecars, clock);
    return null;
  } catch (err) {
    if (err instanceof HubTimeout) return timeoutRefusal(err);
    return { code: "upload_failed", message: err instanceof Error ? err.message : String(err) };
  }
}

async function publishBuilt(
  built: BuiltWidget,
  target: Parameters<typeof requestOf>[2] & { hubUrl: string; clock?: Clock },
  asHub: ReturnType<typeof renewingCaller>,
  say: (line: string) => void,
): Promise<CliRefusal | null> {
  const { hubUrl, scope, clock } = target;
  const payload = payloadOf(built);
  const request = requestOf(built, payload, target);
  if ("code" in request) return request;

  let answer: Awaited<ReturnType<typeof requestPublish>>;
  try {
    answer = await asHub((token) => requestPublish(hubUrl, token, request, clock));
  } catch (err) {
    return failure(err);
  }
  if (answer.notice) log.warn(answer.notice);
  const unsupported = missingSidecarSupport(payload.sidecars, answer.uploads);
  if (unsupported) return { code: "upload_failed", message: unsupported };
  if (!answer.version) {
    return { code: "hub_refused", message: "The Hub did not say which version it assigned." };
  }

  say(`Uploading ${built.name}`);
  const uploadFailed = await uploadPayload(answer, payload, clock);
  if (uploadFailed) return uploadFailed;

  try {
    const confirmed = await asHub((token) =>
      confirmPublish(hubUrl, token, answer.versionId, entries(payload.sidecars), clock),
    );
    say(`Published ${scope}/${built.name}@${answer.version}`);
    say(`CDN: ${confirmed.bundleUrl}`);
  } catch (err) {
    return failure(err);
  }
  return null;
}

export async function runPublish(
  cwd: string,
  options: PublishOptions = {},
  deps: PublishDeps = terminalDeps(),
): Promise<CommandResult> {
  const refused = (refusal: CliRefusal, items: CommandResult["items"] = []): CommandResult => ({
    refusal,
    items,
  });
  const hub = resolveHub(deps.storedHub(), options.hub);
  const hubUrl = hub.url;
  if (hub.note) deps.say(hub.note);

  const name = resolveName(cwd, options.name);
  if (!name.ok) return refused(name.refusal);
  const scope = resolveScope(cwd, options.scope);
  if (!scope.ok) return refused(scope.refusal);
  const bump = await resolveBump(options.bump, deps);
  if (!bump.ok) return refused(bump.refusal);
  const notes = resolveNotes(options);
  if (!notes.ok) return refused(notes.refusal);
  deps.say(`Publishing as @${scope.value}`);

  const built = await build(cwd, name.value);
  if (!built.ok) return refused(built.refusal, built.items);
  const widget = built.value;

  try {
    await enforceCliVersion(hubUrl);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return refused({ code: "cli_unsupported", message }, built.items);
  }
  const token = await authenticate(hubUrl, options, deps);
  if (!token.ok) return refused(token.refusal, built.items);
  const asHub = renewingCaller(token.value, () => deps.renewToken(hubUrl));

  const floor = await settleSdkFloor(
    cwd,
    widget.name,
    hubUrl,
    {
      info: deps.say,
      confirm: deps.confirm,
      interactive: deps.isTTY,
      allowPrereleaseDash: options.allowPrereleaseDash === true,
    },
    options.minSdk,
  );
  if (!floor.ok) return refused(floor.refusal, built.items);
  if (floor.floor !== widget.manifest.sdkVersion) writeFloor(widget, floor.floor);

  const refusal = await publishBuilt(
    widget,
    {
      hubUrl,
      scope: scope.value,
      bump: bump.value,
      floor: floor.floor,
      releaseNotes: notes.value,
      clock: deps.clock,
    },
    asHub,
    deps.say,
  );
  return refusal ? refused(refusal, built.items) : { items: built.items };
}
