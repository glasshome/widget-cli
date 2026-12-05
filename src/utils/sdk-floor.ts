import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { type DashRelease, dashRequirement } from "@glasshome/widget-contract/dash-releases";
import { deriveFloor, releasesInChangelog } from "@glasshome/widget-contract/sdk-floor";
import { initSync, parse } from "es-module-lexer";
import { lt, minVersion, validRange } from "semver";
import { fetchDashReleases } from "./hub-api";
import { readManifest, writeManifest } from "./manifest";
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
  const distDir = resolve(cwd, "dist");
  const pending = [join(distDir, `${widgetName}.js`)];
  const seen = new Set<string>();
  const parts: string[] = [];
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    const inside = relative(distDir, file);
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

type Settled = { ok: true } | { ok: false; message: string };

type Floor = { ok: true; floor: string; notice: string | null } | { ok: false; message: string };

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
    return {
      ok: false,
      message: "No @glasshome/widget-sdk installed here, so no floor can be set.",
    };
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
    return {
      ok: false,
      message: `The SDK's export history has no entry for ${result.releases.join(", ")}, so no floor can be derived. Run scripts/backfill-export-history.ts in the SDK, then rebuild it.`,
    };
  }
  if (result.kind === "refused") {
    const verb = result.names.length === 1 ? "is" : "are";
    return {
      ok: false,
      message: `${result.names.join(", ")} ${verb} not in any released SDK. Release the SDK first.`,
    };
  }
  if (!isKeptReason(result.reason)) return { ok: true, floor: result.floor, notice: null };
  return kept(result.floor, result.reason);
}

function isLowered(declared: string | undefined, derived: string): boolean {
  const old = declared && validRange(declared) ? minVersion(declared) : null;
  return old !== null && lt(derived, old);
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
  lowerFloor: boolean;
  releasesSignal?: () => AbortSignal;
}

const NO_STABLE_DASH = "No stable Dash runs this yet.";

async function acceptReach(
  range: string,
  releases: DashRelease[],
  deps: FloorDeps,
): Promise<Settled> {
  const oldest = oldestStableDash(range, releases);
  if (oldest) {
    deps.info(`Runs on Dash ${oldest} and later`);
    return { ok: true };
  }
  if (deps.allowPrereleaseDash) {
    deps.info(`${NO_STABLE_DASH} Publishing anyway (--allow-prerelease-dash).`);
    return { ok: true };
  }
  if (!deps.interactive) {
    return {
      ok: false,
      message: `${NO_STABLE_DASH} Pass --allow-prerelease-dash to publish anyway.`,
    };
  }
  if (await deps.confirm(`${NO_STABLE_DASH} Publish anyway?`)) return { ok: true };
  return { ok: false, message: "Publish cancelled." };
}

/** Derive the widget's sdkVersion floor from its built bundle, say which Dash it reaches, and write it once publish proceeds. */
export async function settleSdkFloor(
  cwd: string,
  widgetName: string,
  hubUrl: string,
  deps: FloorDeps,
): Promise<Settled> {
  const floor = floorOf(cwd, widgetName);
  if (!floor.ok) return floor;
  const range = `^${floor.floor}`;
  if (floor.notice) deps.info(floor.notice);

  const manifest = readManifest(cwd, widgetName);
  if (isLowered(manifest.sdkVersion, floor.floor)) {
    if (!deps.lowerFloor) {
      return {
        ok: false,
        message: `The built bundle needs SDK ${range}, below the manifest's ${manifest.sdkVersion}. A floor set for behaviour the imports cannot show would be dropped. Pass --lower-floor to publish at ${range}.`,
      };
    }
    deps.info(`Lowering the floor from ${manifest.sdkVersion} to ${range} (--lower-floor)`);
  }

  let releases: DashRelease[];
  try {
    releases = await fetchDashReleases(hubUrl, deps.releasesSignal?.());
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Could not read Dash releases from ${hubUrl}: ${detail}` };
  }

  const reach = await acceptReach(range, releases, deps);
  if (!reach.ok) return reach;

  manifest.sdkVersion = range;
  writeManifest(cwd, widgetName, manifest);
  return reach;
}
