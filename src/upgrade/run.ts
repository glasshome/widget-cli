import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { systemClock, withDeadline } from "@glasshome/widget-contract/clock";
import semver from "semver";
import { runBuild } from "../build/run-build";
import type { CliRefusal } from "../cli/codes";
import { findInstallRoot, findProject } from "../cli/project";
import type { CommandResult } from "../cli/report";
import { SCAFFOLD_PINS } from "../scaffold/render";
import { getInstalledSdkVersion } from "../utils/sdk-version";
import { toItems } from "./report";
import { runRules, type RulesRun } from "./v2/engine";

const SDK_PKG = "@glasshome/widget-sdk";
const BUILT_SDK_MAJOR = 2;
const REGISTRY_DEADLINE_MS = 5000;
const COMMIT_LINE = 'git commit -am "before SDK 2"';
export const RERUN_LINE = "bunx @glasshome/widget-cli@1 upgrade --allow-dirty";

type DependencySection = "peerDependencies" | "devDependencies" | "dependencies";
type PackageManifest = Partial<Record<DependencySection, Record<string, string>>>;

export function sdkDependencySection(pkg: PackageManifest): DependencySection | null {
  const sections: DependencySection[] = ["peerDependencies", "devDependencies", "dependencies"];
  return sections.find((section) => pkg[section]?.[SDK_PKG] !== undefined) ?? null;
}

interface SdkPins {
  solid: string;
  web: string;
  typescript: string;
}

export interface UpgradeDeps {
  install(root: string): Promise<{ ok: boolean; stderr: string }>;
  build(root: string): Promise<CommandResult>;
  sdkPackage(version: string): Promise<SdkPins | null>;
  pins?: Readonly<Record<string, string>>;
}

export interface UpgradeOptions {
  to?: string;
  dry?: boolean;
  allowDirty?: boolean;
}

interface UpgradeSummary {
  widgets: number;
  files: number;
  done: number;
  rewritten: number;
  check: number;
  fix: number;
  already: boolean;
}

export type UpgradeResult = CommandResult & {
  summary: UpgradeSummary;
  build: { ok: boolean; errors: number; widgets: number } | { ran: false };
  diff?: string;
};

const EMPTY_SUMMARY: UpgradeSummary = {
  widgets: 0,
  files: 0,
  done: 0,
  rewritten: 0,
  check: 0,
  fix: 0,
  already: false,
};

const refused = (refusal: CliRefusal): UpgradeResult => ({
  refusal,
  items: [],
  summary: EMPTY_SUMMARY,
  build: { ok: false, errors: 0, widgets: 0 },
});

async function installWithBun(root: string): Promise<{ ok: boolean; stderr: string }> {
  const proc = Bun.spawn(["bun", "install"], { cwd: root, stdout: "ignore", stderr: "pipe" });
  const [stderr] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  return { ok: proc.exitCode === 0, stderr: stderr.trim() };
}

async function fetchSdkPins(version: string, signal: AbortSignal): Promise<SdkPins | null> {
  const res = await fetch(`https://registry.npmjs.org/${SDK_PKG}/${version}`, { signal });
  if (!res.ok) return null;
  const manifest = (await res.json()) as { peerDependencies?: Record<string, string> };
  const peers = manifest.peerDependencies ?? {};
  const [solid, web, typescript] = [peers["solid-js"], peers["@solidjs/web"], peers.typescript];
  return solid && web && typescript ? { solid, web, typescript } : null;
}

async function readSdkPins(version: string): Promise<SdkPins | null> {
  const controller = new AbortController();
  const work = fetchSdkPins(version, controller.signal).catch(() => null);
  const settled = await withDeadline(systemClock, work, REGISTRY_DEADLINE_MS);
  if (settled.ok) return settled.value;
  controller.abort();
  return null;
}

const DEFAULT_DEPS: UpgradeDeps = {
  install: installWithBun,
  build: (root) => runBuild(root),
  sdkPackage: readSdkPins,
};

function readPackage(root: string): PackageManifest {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as PackageManifest;
}

function declaredSdkVersion(root: string): semver.SemVer | null {
  const pkg = readPackage(root);
  const section = sdkDependencySection(pkg);
  const range = section ? pkg[section]?.[SDK_PKG] : undefined;
  return range && semver.validRange(range) ? semver.minVersion(range) : null;
}

function projectSdkVersion(root: string): semver.SemVer | null {
  const declared = declaredSdkVersion(root);
  if (declared) return declared;
  const installed = getInstalledSdkVersion(root);
  return installed ? semver.parse(installed) : null;
}

function targetOf(to: string | undefined): { version: string } | CliRefusal {
  if (to === undefined) return { version: SCAFFOLD_PINS[SDK_PKG] ?? "" };
  const floor = semver.validRange(to) ? semver.minVersion(to) : null;
  if (floor?.major === BUILT_SDK_MAJOR) return { version: to };
  return {
    code: "to_wrong_major",
    message: `--to ${to} is not an SDK 2 version.`,
    next: "bunx @glasshome/widget-cli@1 upgrade",
  };
}

async function preflight(
  root: string,
  options: UpgradeOptions,
  deps: UpgradeDeps,
): Promise<{ sdk: semver.SemVer | null; pins: Record<string, string> } | CliRefusal> {
  const sdk = projectSdkVersion(root);
  if (sdk?.major === 0) {
    return {
      code: "sdk_too_old",
      message: `This project builds with ${SDK_PKG} ${sdk.major}.${sdk.minor}. Move it to SDK 1 with widget-cli 0.23 first.`,
      next: "bunx @glasshome/widget-cli@0.23 upgrade",
    };
  }
  const target = targetOf(options.to);
  if ("code" in target) return target;
  const pins = { ...SCAFFOLD_PINS, ...deps.pins };
  if (options.to !== undefined && target.version !== SCAFFOLD_PINS[SDK_PKG]) {
    const found = await deps.sdkPackage(target.version);
    if (!found) {
      return {
        code: "registry_unreachable",
        message: `Could not read ${SDK_PKG}@${target.version} from the npm registry.`,
        next: "Check your network, then run the command again.",
      };
    }
    Object.assign(pins, {
      [SDK_PKG]: target.version,
      "solid-js": found.solid,
      "@solidjs/web": found.web,
      typescript: found.typescript,
    });
  }
  return { sdk, pins };
}

function installIsStale(root: string): boolean {
  const declared = declaredSdkVersion(root);
  if (!declared) return false;
  const installed = getInstalledSdkVersion(root);
  return installed === null || semver.major(installed) !== declared.major;
}

function git(root: string, ...args: string[]): { ok: boolean; out: string } {
  const proc = Bun.spawnSync(["git", "-C", root, ...args], { stderr: "ignore" });
  return { ok: proc.exitCode === 0, out: proc.stdout.toString() };
}

function gitGuard(root: string): CliRefusal | null {
  if (!git(root, "rev-parse", "--is-inside-work-tree").ok) {
    return {
      code: "not_a_repo",
      message:
        "This project is not in a git repository. upgrade rewrites files in place, and git is how you undo it.",
      next: `git init && git add . && git commit -m "before SDK 2"`,
    };
  }
  if (git(root, "check-ignore", "-q", ".").ok) {
    return {
      code: "not_a_repo",
      message:
        "This project folder is ignored by git, so git cannot undo the rewrites. Remove it from the ignore rules, or accept that and continue.",
      next: "bun widget upgrade --allow-dirty",
    };
  }
  const prefix = git(root, "rev-parse", "--show-prefix").out.trim();
  const first = git(root, "status", "--porcelain", "-uall", "--", ".").out.split("\n")[0];
  if (!first) return null;
  const raw = first.slice(3).replace(/^"|"$/g, "");
  const path = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  if (installIsStale(root)) {
    return {
      code: "dirty_tree",
      message: `${path} has uncommitted changes, and the installed SDK does not match package.json: a previous upgrade run left these changes: re-run with --allow-dirty to continue.`,
      next: "bun widget upgrade --allow-dirty",
    };
  }
  return {
    code: "dirty_tree",
    message: `${path} has uncommitted changes. upgrade rewrites files in place; commit first so git checkout . undoes it.`,
    next: COMMIT_LINE,
  };
}

function dryDiff(root: string, written: RulesRun["written"]): string {
  const scratch = mkdtempSync(join(tmpdir(), "glasshome-upgrade-diff-"));
  try {
    for (const [path, text] of Object.entries(written)) {
      for (const [side, content] of [
        ["before", existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null],
        ["after", text],
      ] as const) {
        if (content === null) continue;
        mkdirSync(dirname(join(scratch, side, path)), { recursive: true });
        writeFileSync(join(scratch, side, path), content);
      }
    }
    for (const side of ["before", "after"]) mkdirSync(join(scratch, side), { recursive: true });
    const proc = Bun.spawnSync(["git", "diff", "--no-index", "--no-color", "before", "after"], {
      cwd: scratch,
    });
    return proc.stdout.toString().replaceAll("a/before/", "a/").replaceAll("b/after/", "b/");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function summarize(rules: RulesRun, sdkMajor: number | null, listed: number): UpgradeSummary {
  const count = (status: "done" | "check" | "fix") =>
    rules.hits.filter((hit) => hit.status === status).length;
  const check = count("check");
  const fix = count("fix");
  return {
    widgets: rules.widgets,
    files: rules.scanned,
    done: count("done"),
    rewritten: rules.edits,
    check,
    fix,
    already: rules.edits === 0 && check + fix + listed === 0 && sdkMajor === BUILT_SDK_MAJOR,
  };
}

function sdkNotMoved(
  moved: semver.SemVer | null,
  rules: RulesRun,
  sdkMajor: number | null,
): UpgradeResult {
  return {
    ...refused({
      code: "sdk_not_moved",
      message: `${SDK_PKG} in package.json still resolves to ${moved ? `SDK ${moved.major}` : "no known version"}. The rewrites stay; git checkout . undoes them.`,
      next: `Set ${SDK_PKG} to ^${BUILT_SDK_MAJOR} in package.json, then run ${RERUN_LINE}`,
    }),
    summary: summarize(rules, sdkMajor, 0),
  };
}

async function installFailure(
  root: string,
  deps: UpgradeDeps,
  rules: RulesRun,
  sdkMajor: number | null,
): Promise<UpgradeResult | undefined> {
  const installed = await deps.install(findInstallRoot(root).root);
  if (installed.ok) return undefined;
  return {
    ...refused({
      code: "install_failed",
      message: `bun install failed: ${installed.stderr}. The rewrites stay; git checkout . undoes them.`,
      next: "Fix the cause above, then run bun widget upgrade --allow-dirty",
    }),
    summary: summarize(rules, sdkMajor, 0),
  };
}

export async function runUpgrade(
  cwd: string,
  options: UpgradeOptions = {},
  deps: UpgradeDeps = DEFAULT_DEPS,
): Promise<UpgradeResult> {
  const found = findProject(cwd);
  if (!found.ok) return refused(found.refusal);
  const { root } = found;

  const start = await preflight(root, options, deps);
  if ("code" in start) return refused(start);

  if (!options.allowDirty && !options.dry) {
    const guard = gitGuard(root);
    if (guard) return refused(guard);
  }

  const rules = await runRules(root, { dry: options.dry, pins: start.pins });
  const sdkMajor = start.sdk?.major ?? null;

  if (options.dry) {
    const items = toItems(rules.hits, { items: [] });
    return {
      items,
      summary: summarize(rules, sdkMajor, 0),
      build: { ran: false },
      diff: dryDiff(root, rules.written),
    };
  }

  const moved = projectSdkVersion(root);
  if (moved?.major !== BUILT_SDK_MAJOR) return sdkNotMoved(moved, rules, sdkMajor);

  if (rules.edits > 0 || installIsStale(root)) {
    const failed = await installFailure(root, deps, rules, sdkMajor);
    if (failed) return failed;
  }

  const built = await deps.build(root);
  const errors = built.items.filter((item) => item.status === "error").length;
  const items = toItems(rules.hits, built);
  return {
    refusal: built.refusal,
    items,
    summary: summarize(rules, sdkMajor, items.length),
    build: { ok: !built.refusal && errors === 0, errors, widgets: rules.widgets },
  };
}
