import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type DashRelease, dashRequirement } from "@glasshome/widget-contract/dash-releases";
import { deriveFloor, releasesInChangelog } from "@glasshome/widget-contract/sdk-floor";
import { initSync, parse } from "es-module-lexer";
import { gt, minVersion, validRange } from "semver";
import type { CliRefusal } from "../cli/codes";
import { fetchDashReleases } from "./hub-api";
import { distPaths } from "./manifest";
import { isBunGlobalCache } from "./resolution";
import { getInstalledSdkVersion } from "./sdk-version";

function relativeImports(code: string): string[] | null {
  initSync();
  try {
    return parse(code)[0]
      .map((imp) => imp.n)
      .filter((n): n is string => n !== undefined && (n.startsWith("./") || n.startsWith("../")));
  } catch {
    return null;
  }
}

/** The widget's entry plus every chunk it imports by relative path; null when one cannot be read. */
function readBuiltChunks(cwd: string, widgetName: string): string | null {
  const { dir, js } = distPaths(cwd, widgetName);
  const pending = [js];
  const seen = new Set<string>();
  const parts: string[] = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const inside = relative(dir, file);
    if (inside.startsWith("..") || inside.startsWith(sep) || !existsSync(file)) return null;
    let code: string;
    try {
      code = readFileSync(file, "utf-8");
    } catch {
      return null;
    }
    parts.push(code);
    const specs = relativeImports(code);
    if (specs === null) return null;
    for (const spec of specs) pending.push(resolve(dirname(file), spec));
  }
  return parts.join("\n");
}

interface ExportRecord {
  history: Record<string, string[]>;
  /** The releases the history must cover; "trusted" for a published SDK, whose history is complete when it ships. */
  releases: string[] | "trusted";
}

function readExportHistory(cwd: string): ExportRecord | null {
  try {
    const require = createRequire(join(cwd, "package.json"));
    const path = require.resolve("@glasshome/widget-sdk/export-history");
    if (isBunGlobalCache(path)) return null;
    const history = JSON.parse(readFileSync(path, "utf-8"));
    const changelog = join(dirname(path), "..", "CHANGELOG.md");
    const releases = existsSync(changelog)
      ? releasesInChangelog(readFileSync(changelog, "utf-8"))
      : "trusted";
    return { history, releases };
  } catch {
    return null;
  }
}

type Settled = { ok: true; floor: string } | { ok: false; refusal: CliRefusal };

type Floor =
  | { ok: true; floor: string; notice: string | null }
  | { ok: false; refusal: CliRefusal };

export function floorRefusal(names: string[]): CliRefusal {
  return {
    code: "floor_unknown",
    message: `The installed widget SDK has no export history for ${names.join(", ")}.`,
    next: "Update @glasshome/widget-sdk.",
  };
}

const noFloor = (message: string): Floor => ({
  ok: false,
  refusal: { code: "floor_unknown", message },
});

/** The floor a publish settles on: the derived range, raised to `requested` when that is higher. */
export function minSdk(derived: string, requested?: string): Settled {
  if (requested === undefined) return { ok: true, floor: derived };
  const asked = validRange(requested) ? minVersion(requested) : null;
  const base = minVersion(derived);
  if (!asked || !base) {
    const message = `--min-sdk ${requested} is not a version range like ^2.1.0.`;
    return { ok: false, refusal: { code: "min_sdk_below_floor", message } };
  }
  if (gt(base, asked)) {
    const message = `--min-sdk ${requested} is below the floor the bundle needs (${derived}).`;
    return { ok: false, refusal: { code: "min_sdk_below_floor", message } };
  }
  return { ok: true, floor: requested };
}

const KEPT_BECAUSE = {
  namespace_import: "the widget imports the SDK as a namespace",
  direct_ui_import: "the widget imports @glasshome/ui directly",
  no_history: "the installed SDK predates export history",
  unreadable: "the built bundle could not be read",
} as const;

const isKeptReason = (why: string): why is keyof typeof KEPT_BECAUSE =>
  Object.hasOwn(KEPT_BECAUSE, why);

function kept(buildSdk: string, why: keyof typeof KEPT_BECAUSE): Floor {
  return {
    ok: true,
    floor: buildSdk,
    notice: `Floor kept at ${buildSdk}: ${KEPT_BECAUSE[why]}`,
  };
}

function floorOf(cwd: string, widgetName: string): Floor {
  const buildSdk = getInstalledSdkVersion(cwd);
  if (!buildSdk) {
    return noFloor("No @glasshome/widget-sdk installed here, so no floor can be set.");
  }
  const record = readExportHistory(cwd);
  if (!record) return kept(buildSdk, "no_history");
  const code = readBuiltChunks(cwd, widgetName);
  if (code === null) return kept(buildSdk, "unreadable");

  const result = deriveFloor({
    code,
    history: record.history,
    buildSdk,
    releases: record.releases,
  });
  if (result.kind === "incomplete") {
    return noFloor(
      `The SDK's export history has no entry for ${result.releases.join(", ")}, so no floor can be derived. Run scripts/backfill-export-history.ts in the SDK, then rebuild it.`,
    );
  }
  if (result.kind === "refused") {
    return { ok: false, refusal: floorRefusal(result.names) };
  }
  if (!isKeptReason(result.reason)) return { ok: true, floor: result.floor, notice: null };
  return kept(result.floor, result.reason);
}

/** Oldest stable Dash whose SDK satisfies `range`, as a Dash on no channel would be told to update to. */
function oldestStableDash(range: string, releases: DashRelease[]): string | null {
  const needs = dashRequirement(range, releases, { version: "0.0.0", stage: null });
  return needs?.kind === "update" ? needs.version : null;
}

export interface FloorDeps {
  info: (line: string) => void;
  confirm: (message: string) => Promise<boolean>;
  interactive: boolean;
  allowPrereleaseDash: boolean;
  releasesSignal?: () => AbortSignal;
}

const NO_STABLE_DASH = "No stable Dash runs this yet.";

const refuse = (code: CliRefusal["code"], message: string): Settled => ({
  ok: false,
  refusal: { code, message },
});

async function acceptReach(
  range: string,
  releases: DashRelease[],
  deps: FloorDeps,
): Promise<Settled> {
  const accepted: Settled = { ok: true, floor: range };
  const oldest = oldestStableDash(range, releases);
  if (oldest) {
    deps.info(`Runs on Dash ${oldest} and later`);
    return accepted;
  }
  if (deps.allowPrereleaseDash) {
    deps.info(`${NO_STABLE_DASH} Publishing anyway (--allow-prerelease-dash).`);
    return accepted;
  }
  if (!deps.interactive) {
    return refuse(
      "no_stable_dash",
      `${NO_STABLE_DASH} Pass --allow-prerelease-dash to publish anyway.`,
    );
  }
  if (await deps.confirm(`${NO_STABLE_DASH} Publish anyway?`)) return accepted;
  return refuse("publish_cancelled", "Publish cancelled.");
}

/** Derives the widget's sdkVersion floor from its built bundle, raises it to `requested`, and says which Dash it reaches. */
export async function settleSdkFloor(
  cwd: string,
  widgetName: string,
  hubUrl: string,
  deps: FloorDeps,
  requested?: string,
): Promise<Settled> {
  const derived = floorOf(cwd, widgetName);
  if (!derived.ok) return derived;
  if (derived.notice) deps.info(derived.notice);
  const settled = minSdk(`^${derived.floor}`, requested);
  if (!settled.ok) return settled;

  let releases: DashRelease[];
  try {
    releases = await fetchDashReleases(hubUrl, deps.releasesSignal?.());
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return refuse("hub_refused", `Could not read Dash releases from ${hubUrl}: ${detail}`);
  }

  return acceptReach(settled.floor, releases, deps);
}
