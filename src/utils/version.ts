import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { log } from "@clack/prompts";
import { type Clock, systemClock, withDeadline } from "@glasshome/widget-contract/clock";
import semver from "semver";
import { UPGRADE_LINE } from "../cli/names";
import { hubFetch } from "./hub-fetch";

/** This CLI's own version, read from the package.json it ships with. */
export function getCliVersion(): string {
  try {
    const pkgPath = resolve(import.meta.dir, "../../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * Ask the hub for the minimum CLI version its protocol still accepts and stop
 * with an actionable message when this CLI is below it. Older hub-facing breaks
 * (e.g. the 0.4.11 OAuth redirect change) surfaced as opaque errors; this turns
 * them into "update your CLI". Network/parse failures are non-fatal: the check
 * never blocks publishing when the hub can't be reached.
 */
export async function enforceCliVersion(hubUrl: string, clock: Clock = systemClock): Promise<void> {
  const current = getCliVersion();

  let minSupported: string | undefined;
  try {
    const res = await hubFetch(
      "checking the CLI version",
      `${hubUrl}/api/widgets/cli-version`,
      {},
      clock,
    );
    if (res.ok) {
      const data = JSON.parse(res.text) as { minSupported?: string };
      minSupported = data.minSupported;
    }
  } catch {
    return;
  }

  if (minSupported && semver.valid(minSupported) && semver.lt(current, minSupported)) {
    throw new Error(
      `This widget CLI (${current}) is no longer supported by ${hubUrl} (minimum ${minSupported}).\n` +
        "Update it:  bun add -g @glasshome/widget-cli@latest\n" +
        "Or run once without installing:  bunx @glasshome/widget-cli@latest <command>",
    );
  }
}

const UPDATE_CACHE_FILE = join(homedir(), ".glasshome", "update-check.json");
// Hit npm at most once per day; every other run reads the cached result.
const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Cap the daily refresh so a slow registry never stalls a command.
const UPDATE_FETCH_TIMEOUT_MS = 2000;
const CLI_PKG = "@glasshome/widget-cli";
const SDK_PKG = "@glasshome/widget-sdk";

interface UpdateCache {
  lastCheck: number;
  cli: string | null;
  sdk: string | null;
}

function notifierDisabled(): boolean {
  return Boolean(process.env.GLASSHOME_NO_UPDATE_NOTIFIER || process.env.CI);
}

function readUpdateCache(): UpdateCache | null {
  try {
    const raw = JSON.parse(readFileSync(UPDATE_CACHE_FILE, "utf-8")) as Partial<UpdateCache>;
    if (typeof raw.lastCheck === "number") {
      return {
        lastCheck: raw.lastCheck,
        cli: typeof raw.cli === "string" ? raw.cli : null,
        sdk: typeof raw.sdk === "string" ? raw.sdk : null,
      };
    }
  } catch {}
  return null;
}

function writeUpdateCache(cache: UpdateCache): void {
  try {
    mkdirSync(join(homedir(), ".glasshome"), { recursive: true });
    writeFileSync(UPDATE_CACHE_FILE, JSON.stringify(cache), { mode: 0o600 });
  } catch {}
}

async function readRegistry(pkg: string, signal: AbortSignal): Promise<string | null> {
  const res = await fetch(`https://registry.npmjs.org/${pkg}/latest`, { signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { version?: string };
  return data.version ?? null;
}

/** A registry read, answer and body under one 2 s deadline; null when it fails or stalls. */
export async function latestVersion(
  clock: Clock,
  read: (signal: AbortSignal) => Promise<string | null>,
): Promise<string | null> {
  const controller = new AbortController();
  const work = read(controller.signal).catch(() => null);
  const settled = await withDeadline(clock, work, UPDATE_FETCH_TIMEOUT_MS);
  if (settled.ok) return settled.value;
  controller.abort();
  return null;
}

/**
 * Latest published cli + sdk versions, refreshing the shared daily cache when
 * stale. Warm runs stay offline; a failed refresh keeps the last known value.
 */
async function getLatestVersions(): Promise<{ cli: string | null; sdk: string | null }> {
  const cache = readUpdateCache();
  const now = Date.now();
  if (cache && now - cache.lastCheck < UPDATE_CHECK_INTERVAL_MS) {
    return { cli: cache.cli, sdk: cache.sdk };
  }
  const [cli, sdk] = await Promise.all([
    latestVersion(systemClock, (signal) => readRegistry(CLI_PKG, signal)),
    latestVersion(systemClock, (signal) => readRegistry(SDK_PKG, signal)),
  ]);
  const merged = { cli: cli ?? cache?.cli ?? null, sdk: sdk ?? cache?.sdk ?? null };
  writeUpdateCache({ lastCheck: now, ...merged });
  return merged;
}

/**
 * Best-effort nudge: warn when a newer CLI is published on npm. Runs on every
 * command but only queries the registry once per day (shared cache in
 * ~/.glasshome/update-check.json) so warm runs stay offline and instant. Never
 * blocks; any failure (offline, registry hiccup) is swallowed. Opt out with
 * GLASSHOME_NO_UPDATE_NOTIFIER or CI.
 */
export async function notifyCliUpdate(): Promise<void> {
  if (notifierDisabled()) return;

  const nudge = cliNudge(getCliVersion(), (await getLatestVersions()).cli);
  if (nudge) log.warn(nudge);
}

/** The warning for a CLI behind the latest one of its own major, or null; a new major comes through upgrade. */
export function cliNudge(current: string, latest: string | null): string | null {
  if (!latest || !semver.valid(latest) || !semver.valid(current)) return null;
  if (!semver.gt(latest, current) || semver.major(latest) !== semver.major(current)) return null;
  return `A newer widget CLI is available (${current} → ${latest}). Update:  bun add -d ${CLI_PKG}@${latest}`;
}

/** The @glasshome/widget-sdk version this project declares in its package.json. */
function getProjectSdkVersion(cwd: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf-8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const range =
      pkg.peerDependencies?.[SDK_PKG] ??
      pkg.devDependencies?.[SDK_PKG] ??
      pkg.dependencies?.[SDK_PKG];
    if (!range) return null;
    const clean = range.replace(/^[\^~]/, "");
    return semver.valid(clean) ? clean : null;
  } catch {
    return null;
  }
}

interface LatestVersions {
  cli: string | null;
  sdk: string | null;
}

/** The warning for a project whose SDK range is behind the latest SDK, or null when it is not. */
export function sdkNudge(range: string, latest: LatestVersions): string | null {
  const declared = semver.validRange(range) ? semver.minVersion(range) : null;
  if (!declared || !latest.sdk || !semver.valid(latest.sdk) || !semver.gt(latest.sdk, declared)) {
    return null;
  }
  if (semver.major(latest.sdk) > declared.major) {
    return `Widget SDK ${semver.major(latest.sdk)} is out (${latest.sdk}). Move this project to it: ${UPGRADE_LINE}`;
  }
  return `A newer widget SDK is available (${declared.version} → ${latest.sdk}). Update:  bun widget upgrade`;
}

/**
 * Best-effort nudge: warn when the project's @glasshome/widget-sdk is behind the
 * latest published SDK. Same throttled cache as the CLI check; opt out the same
 * way. No-ops outside a widget project or when the pin isn't a plain version.
 */
export async function notifySdkUpdate(cwd: string): Promise<void> {
  if (notifierDisabled()) return;

  const declared = getProjectSdkVersion(cwd);
  if (!declared) return;

  const message = sdkNudge(declared, await getLatestVersions());
  if (message) log.warn(message);
}
