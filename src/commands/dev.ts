import { createHash } from "node:crypto";
import { existsSync, readFileSync, watch } from "node:fs";
import { resolve } from "node:path";
import { log, note, spinner } from "@clack/prompts";
import { type Clock, systemClock, type TimerHandle } from "@glasshome/widget-contract/clock";
import color from "picocolors";
import { type BuiltWidget, runBuild } from "../build/run-build";
import { createIntrospectSession } from "../build/vite";
import type { IntrospectSession } from "../build/vite/introspect-session";
import type { CliRefusal } from "../cli/codes";
import { type CommandResult, formatItem, formatRefusal, printResult } from "../cli/report";
import { trpcMutate, trpcQuery } from "../utils/api";
import {
  clearHostToken,
  type DeviceGrant,
  type DevicePollOutcome,
  deviceAuthorize,
  extractHost,
  getHostToken,
  pollDeviceToken,
  storeHostToken,
} from "../utils/auth";
import { builtLocaleFiles } from "../utils/catalogs";
import {
  type DevFlags,
  devMode,
  parseConfig,
  parseSizes,
  parseThemes,
  runPreview,
  runSweepPreview,
  type SweepFlags,
  wantsSweep,
} from "../preview/run";
import { DEFAULT_DASH } from "../preview/stage";
import { type HarnessServer, serveBuilt } from "../preview/serve";
import { lintSource } from "../utils/lint-source";
import { discoverWidgets, distPaths } from "../utils/manifest";
import { projectSdkRefusal } from "../utils/widget-build";

const DEBOUNCE_MS = 150;

export interface DevOptions {
  dash?: string;
  reAuth?: boolean;
  only?: string[];
  png?: boolean;
  isolate?: boolean;
  sweep?: SweepFlags;
  /** Returns after the first upload; the command line never sets it. */
  once?: boolean;
}

export function devVersion(bundle: Uint8Array): string {
  return `0.0.0-dev.h${createHash("sha256").update(bundle).digest("hex").slice(0, 8)}`;
}

const hostsWithoutCatalogs = new Set<string>();

/** Uploads one built widget's bundle, stylesheet and catalogs, and registers it with the built manifest. */
export async function uploadWidget(
  apiUrl: string,
  cwd: string,
  widget: Pick<BuiltWidget, "name">,
  token: string,
): Promise<void> {
  const api = apiUrl.replace(/\/$/, "");
  const slug = widget.name;
  const paths = distPaths(cwd, slug);
  const bundle = readFileSync(paths.js);

  const post = (type: string, body: BodyInit, path = "") =>
    fetch(`${api}/bundles/local/local/${slug}${path}`, {
      method: "POST",
      headers: { "Content-Type": type, Authorization: `Bearer ${token}` },
      body,
    });

  const uploadRes = await post("application/javascript", bundle);
  if (!uploadRes.ok) {
    throw new Error(`Failed to upload bundle for ${slug}: HTTP ${uploadRes.status}`);
  }

  let cssUrl: string | undefined;
  if (existsSync(paths.css)) {
    const cssRes = await post("text/css", readFileSync(paths.css));
    if (!cssRes.ok) {
      throw new Error(`Failed to upload stylesheet for ${slug}: HTTP ${cssRes.status}`);
    }
    cssUrl = `/bundles/local/local/${slug}/bundle.css`;
  }

  const version = devVersion(bundle);
  const manifest = { ...JSON.parse(readFileSync(paths.manifest, "utf-8")), version };

  await trpcMutate({
    apiUrl: api,
    path: "widget.register",
    token,
    input: {
      scope: "local",
      name: slug,
      version,
      bundleUrl: `/bundles/local/local/${slug}/bundle.js`,
      ...(cssUrl ? { cssUrl } : {}),
      manifestJson: JSON.stringify(manifest),
    },
  });

  if (hostsWithoutCatalogs.has(api)) return;
  for (const file of builtLocaleFiles(resolve(cwd, "dist"), slug)) {
    const res = await post(
      "application/json",
      readFileSync(file.path, "utf-8"),
      `/locales/${file.tag}`,
    );
    if (res.status === 404) {
      hostsWithoutCatalogs.add(api);
      log.warn(
        "This dashboard has no route for widget translations, so it shows your widgets in English. Dash 1.6 and later take them.",
      );
      return;
    }
    if (!res.ok) {
      throw new Error(
        `Failed to upload ${file.tag} catalog for ${slug}: HTTP ${res.status} ${await res.text()}`,
      );
    }
  }
}

type Spinner = ReturnType<typeof spinner>;

async function validStoredToken(api: string, host: string): Promise<string> {
  const existingToken = getHostToken(host);
  if (!existingToken) return "";
  try {
    const check = await fetch(`${api}/api/auth/get-session`, {
      headers: { Authorization: `Bearer ${existingToken}` },
    });
    const body = check.ok ? ((await check.json()) as { session?: unknown } | null) : null;
    if (body?.session) {
      log.info("Using stored credentials");
      return existingToken;
    }
    clearHostToken(host);
    log.warn("Stored credentials expired, re-authenticating");
  } catch {
    log.warn("Could not validate stored credentials, re-authenticating");
  }
  return "";
}

const POLL_FAILURE_MESSAGE: Record<
  Exclude<DevicePollOutcome["kind"], "authorized" | "error" | "failed" | "timeout">,
  string
> = {
  missing_token: "Auth response missing session token",
  denied: "Authorization denied",
  expired: "Device code expired",
};

function reportPollOutcome(outcome: DevicePollOutcome, s: Spinner): void {
  switch (outcome.kind) {
    case "authorized":
    case "timeout":
      return;
    case "error":
      s.stop(`Auth error: ${outcome.code}`);
      return;
    case "failed":
      s.stop("Authorization failed");
      log.warn(`Error polling for token: ${outcome.message}`);
      return;
    default:
      s.stop(POLL_FAILURE_MESSAGE[outcome.kind]);
  }
}

async function authorizeThisDevice(api: string, host: string, s: Spinner): Promise<string> {
  s.start("Requesting authorization code...");
  let grant: DeviceGrant;
  try {
    grant = await deviceAuthorize(api);
  } catch (err) {
    s.stop("Failed to request device code");
    log.warn(
      `Could not reach dashboard at ${api}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return "";
  }

  s.stop("Authorization code ready");
  log.info(`Open in browser: ${grant.verificationUriComplete}`);
  log.info(`Device code: ${grant.userCode}`);
  await import("open").then((m) => m.default(grant.verificationUriComplete)).catch(() => {});

  s.start("Waiting for authorization (approve in your browser)...");
  const outcome = await pollDeviceToken(api, grant);
  reportPollOutcome(outcome, s);
  if (outcome.kind !== "authorized") {
    s.stop("Not authorized");
    return "";
  }
  storeHostToken(host, outcome.token, Date.now() + outcome.expiresIn * 1000);
  s.stop("Authorized");
  return outcome.token;
}

async function obtainToken(api: string, opts: { reAuth?: boolean }, s: Spinner): Promise<string> {
  const host = extractHost(api);
  if (opts.reAuth) {
    clearHostToken(host);
    log.info("Discarded stored credentials (--re-auth)");
  }
  const stored = await validStoredToken(api, host);
  return stored || authorizeThisDevice(api, host, s);
}

// Developer Mode opens the dashboard's /dev and /mcp routes, so only a person switches it on.
async function warnIfDevModeOff(api: string, token: string): Promise<void> {
  const config = await trpcQuery<{ devMode: boolean }>({
    apiUrl: api,
    path: "appConfig.get",
    token,
  }).catch(() => null);
  if (config?.devMode === false) {
    log.warn(
      "Developer mode is off, so the dashboard won't reload your widgets on save. Switch it on in Settings > About > Advanced.",
    );
  }
}

export function createRebuildQueue(
  clock: Clock,
  rebuild: (names: string[]) => Promise<void>,
  debounceMs = DEBOUNCE_MS,
): { changed(name: string): void } {
  const pending = new Set<string>();
  let timer: TimerHandle | undefined;
  let running = false;

  async function flush(): Promise<void> {
    timer = undefined;
    if (running || pending.size === 0) return;
    const names = [...pending];
    pending.clear();
    running = true;
    try {
      await rebuild(names);
    } catch (err) {
      log.warn(`Rebuild failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
      if (pending.size > 0) void flush();
    }
  }

  return {
    changed(name) {
      pending.add(name);
      clock.clearTimeout(timer);
      timer = clock.setTimeout(() => void flush(), debounceMs);
    },
  };
}

function announce(cwd: string, uploads: boolean): void {
  log.success(
    color.green(
      `${uploads ? "Connected" : "Building"}: ${discoverWidgets(cwd).length} widget(s) live`,
    ),
  );
  note(
    [
      `${color.cyan("watching")}  src/ (edits auto-rebuild${uploads ? " & re-upload" : ""})`,
      `${color.cyan("add")}       new widgets with ${color.bold("bun widget add")}`,
      `${color.cyan("stop")}      press ${color.bold("Ctrl+C")} to stop`,
    ].join("\n"),
    "Dev",
  );
}

interface Session {
  cwd: string;
  api?: string;
  token?: string;
  introspect: IntrospectSession;
  board?: HarnessServer;
}

function findingLines(result: CommandResult): string[] {
  if (result.refusal) return [formatRefusal(result.refusal)];
  return result.items.filter((item) => item.status === "error").map(formatItem);
}

async function buildAndPush(session: Session, only?: string[]): Promise<CommandResult> {
  const result = await runBuild(session.cwd, { only, session: session.introspect });
  printResult({ refusal: result.refusal, items: result.items });
  const names = only ?? discoverWidgets(session.cwd);
  try {
    return await pushRebuilt(session, result);
  } finally {
    session.board?.rebuilt(names, findingLines(result));
  }
}

async function pushRebuilt(
  session: Session,
  result: Awaited<ReturnType<typeof runBuild>>,
): Promise<CommandResult> {
  if (result.refusal) return result;
  for (const widget of result.widgets) {
    if (!session.api || !session.token) {
      log.info(`Rebuilt ${widget.name}`);
      continue;
    }
    try {
      await uploadWidget(session.api, session.cwd, widget, session.token);
      log.info(`Rebuilt & uploaded ${widget.name}`);
    } catch (err) {
      log.warn(
        `Upload failed for ${widget.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

async function firstPush(session: Session, widgets: BuiltWidget[]): Promise<CliRefusal | null> {
  if (!session.api || !session.token) return null;
  const s = spinner();
  s.start("Registering widgets with dashboard...");
  try {
    for (const widget of widgets) {
      await uploadWidget(session.api, session.cwd, widget, session.token);
    }
  } catch (err) {
    s.stop("Upload failed");
    return { code: "upload_failed", message: err instanceof Error ? err.message : String(err) };
  }
  s.stop("Widgets registered");
  return null;
}

async function unregister(session: Session, slugs: string[]): Promise<void> {
  if (!session.api || !session.token) return;
  for (const slug of slugs) {
    try {
      await trpcMutate({
        apiUrl: session.api,
        path: "widget.unregister",
        token: session.token,
        input: { scope: "local", name: slug },
      });
    } catch {
      // Non-fatal, API may be down
    }
  }
}

function watchSources(
  session: Session,
  clock: Clock,
  onStop: (stop: () => Promise<void>) => void,
): Promise<void> {
  return new Promise<void>((done) => {
    const queue = createRebuildQueue(clock, async (names) => {
      const known = discoverWidgets(session.cwd);
      const only = names.filter((name) => known.includes(name));
      if (only.length > 0) await buildAndPush(session, only);
    });
    const watcher = watch(resolve(session.cwd, "src"), { recursive: true }, (_event, filename) => {
      if (filename) queue.changed(filename.split(/[\\/]/)[0] ?? filename);
    });
    onStop(async () => {
      watcher.close();
      done();
    });
  });
}

export interface BrowserDeps {
  tty: boolean;
  ci: string | undefined;
  open: (url: string) => Promise<unknown>;
}

const browserDeps = (): BrowserDeps => ({
  tty: process.stdout.isTTY === true,
  ci: process.env.CI,
  open: (url) => import("open").then((m) => m.default(url)),
});

/** Opens the board in the person's own browser; a script, CI or a failed opener leaves the printed URL. */
export async function openBoard(url: string, deps: BrowserDeps = browserDeps()): Promise<boolean> {
  if (!deps.tty || deps.ci) return false;
  try {
    await deps.open(url);
    return true;
  } catch {
    return false;
  }
}

function boardQuery(flags: SweepFlags): string {
  const query = new URLSearchParams();
  if (flags.theme) query.set("theme", parseThemes(flags.theme).join(","));
  if (flags.sizes !== undefined) {
    const sizes = parseSizes(flags.sizes, []);
    if (flags.sizes === "grid" || flags.sizes === true) {
      throw new Error("--sizes grid is the --png sweep's grid; give WIDTHxHEIGHT pairs here");
    }
    query.set("sizes", sizes.map((b) => `${b.width}x${b.height}`).join(","));
  }
  if (flags.example) query.set("example", flags.example);
  if (flags.sheet) query.set("sheet", flags.sheet);
  if (flags.at) {
    const at = new Date(flags.at);
    if (Number.isNaN(at.getTime())) throw new Error(`--at takes an ISO time (got "${flags.at}")`);
    query.set("at", at.toISOString());
  }
  const config = parseConfig(flags.config);
  if (config) query.set("cfg", Buffer.from(JSON.stringify(config)).toString("base64url"));
  for (const service of flags.service ?? []) query.append("svc", service);
  const text = query.toString();
  return text ? `?${text}` : "";
}

async function startBoard(
  session: Session,
  widgets: BuiltWidget[],
  options: DevOptions,
): Promise<void> {
  let query: string;
  try {
    query = boardQuery(options.sweep ?? {});
  } catch (err) {
    log.warn(err instanceof Error ? err.message : String(err));
    query = "";
  }
  try {
    session.board = await serveBuilt(
      session.cwd,
      widgets,
      options.dash ?? DEFAULT_DASH,
      () => {},
      (line) => log.info(line),
    );
  } catch (err) {
    log.warn(`The board could not start: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const url = `${session.board.board}${query}`;
  log.info(`Board  ${url}`);
  log.info("Saving rebuilds and redraws the board. Ctrl+C stops.");
  await openBoard(url);
}

async function renderPngs(cwd: string, options: DevOptions): Promise<CommandResult> {
  const sweep = options.sweep ?? {};
  const only = options.only ?? [];
  const built = await runBuild(cwd, { only: only.length > 0 ? only : undefined });
  if (built.refusal || built.items.some((item) => item.status === "error")) {
    return { refusal: built.refusal, items: built.items };
  }
  printResult({ items: built.items });
  return wantsSweep(sweep)
    ? runSweepPreview(cwd, only, sweep, options.dash)
    : runPreview(cwd, only, options.isolate === true, options.dash);
}

export async function runDev(
  cwd: string,
  options: DevOptions = {},
  deps: { clock: Clock } = { clock: systemClock },
): Promise<CommandResult> {
  const refusal = projectSdkRefusal(cwd);
  if (refusal) return { refusal, items: [] };

  const flags: DevFlags = { ...options.sweep, png: options.png, isolate: options.isolate };
  const mode = devMode(flags);
  if (!mode.ok) return { refusal: mode.refusal, items: [] };
  if (mode.mode !== "board") return renderPngs(cwd, options);

  const introspect = createIntrospectSession();
  const session: Session = { cwd, introspect };
  try {
    const result = await runBuild(cwd, { only: options.only, session: introspect });
    const built = {
      ...result,
      items: [...result.items, ...(result.refusal ? [] : lintSource(cwd, options.only))],
    };
    if (built.refusal || built.items.some((item) => item.status === "error")) {
      return { refusal: built.refusal, items: built.items };
    }
    if (built.widgets.length === 0) {
      const refusal: CliRefusal = {
        code: "no_widgets",
        message: "This project has no widgets to build.",
      };
      return { refusal, items: built.items };
    }

    if (options.dash) {
      const api = options.dash.replace(/\/$/, "");
      const token = await obtainToken(api, options, spinner());
      if (!token) {
        return {
          refusal: {
            code: "auth_failed",
            message: `Could not sign in to ${api}.`,
            next: "Log in at the dashboard, then run dev again.",
          },
          items: built.items,
        };
      }
      session.api = api;
      session.token = token;
      const failed = await firstPush(session, built.widgets);
      if (failed) return { refusal: failed, items: built.items };
      await warnIfDevModeOff(api, token);
    }
    if (options.once) return { items: built.items };

    printResult({ items: built.items });
    announce(cwd, session.api !== undefined);
    await startBoard(session, built.widgets, options);
    let stop: (() => Promise<void>) | undefined;
    const running = watchSources(session, deps.clock, (fn) => (stop = fn));
    const slugs = built.widgets.map((widget) => widget.name);
    const onSignal = () => {
      log.info("Stopping...");
      void unregister(session, slugs).then(() => stop?.());
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    await running;
    return { items: [] };
  } finally {
    await session.board?.close();
    await introspect.dispose();
  }
}
