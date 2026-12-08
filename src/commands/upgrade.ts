import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { log, spinner } from "@clack/prompts";
import semver from "semver";
import { installedGuide, writeAgentStubs } from "../utils/agent-guide";
import { buildSdkVersion } from "@glasshome/widget-contract/sdk-version";
import { discoverWidgets, readManifest, writeManifest } from "../utils/manifest";
import { getInstalledSdkVersion } from "../utils/sdk-version";
import { runBuild } from "../build/run-build";
import { findInstallRoot } from "../cli/project";
import type { CliRefusal } from "../cli/codes";
import { type CommandResult, exitCode, printResult } from "../cli/report";

/** Find @glasshome/widget-sdk version from workspace resolution or node_modules. */
function findWorkspaceSdkVersion(monorepoRoot: string): string | null {
  const sdkPkgPaths = [
    join(monorepoRoot, "widget-sdk/package.json"),
    join(monorepoRoot, "node_modules/@glasshome/widget-sdk/package.json"),
  ];

  for (const sdkPath of sdkPkgPaths) {
    if (existsSync(sdkPath)) {
      try {
        const version = buildSdkVersion(JSON.parse(readFileSync(sdkPath, "utf-8")));
        if (version) return version;
      } catch {}
    }
  }
  return null;
}

function refreshAgentStubs(cwd: string): void {
  const { skill, agents } = writeAgentStubs(cwd);
  if (skill !== "kept" || agents !== "kept") {
    log.info("Pointed your coding agent at the SDK's widget guide (.claude/skills, AGENTS.md)");
  }
  if (!installedGuide(cwd)) {
    log.warn(
      "The installed @glasshome/widget-sdk has no widget guide yet; your agent needs SDK 1.19 or later.",
    );
  }
}

const SDK_PKG = "@glasshome/widget-sdk";
const BUILT_SDK_MAJOR = 2;

/** Moves each manifest whose sdkVersion floors at another SDK major onto the installed SDK. */
function moveManifestsToMajor(cwd: string, installed: string): void {
  const major = semver.major(installed);
  for (const name of discoverWidgets(cwd)) {
    if (!existsSync(join(cwd, "src", name, "manifest.json"))) continue;
    const manifest = readManifest(cwd, name);
    const range = manifest.sdkVersion;
    const floor = range && semver.validRange(range) ? semver.minVersion(range) : null;
    if (!floor || floor.major === major) continue;
    manifest.sdkVersion = `^${installed}`;
    writeManifest(cwd, name, manifest);
    log.info(`src/${name}/manifest.json: sdkVersion ${range} to ^${installed}`);
  }
}

type DependencySection = "peerDependencies" | "devDependencies" | "dependencies";
type PackageManifest = Partial<Record<DependencySection, Record<string, string>>>;

const SECTION_FLAG: Record<DependencySection, string[]> = {
  peerDependencies: ["--peer"],
  devDependencies: ["--dev"],
  dependencies: [],
};

/** Which section declares the SDK, so the bump lands where the author put it. */
export function sdkDependencySection(pkg: PackageManifest): DependencySection | null {
  const sections: DependencySection[] = ["peerDependencies", "devDependencies", "dependencies"];
  return sections.find((section) => pkg[section]?.[SDK_PKG] !== undefined) ?? null;
}

/**
 * Standalone project: `bun add` the SDK at the requested version (default
 * latest) into the section that already declares it. Bun installs the SDK's
 * required peers alongside, so @glasshome/ui follows without a second step.
 */
function bumpSdkDependency(
  cwd: string,
  section: DependencySection,
  target: string,
): CliRefusal | null {
  const s = spinner();
  s.start(`Installing ${SDK_PKG}@${target}...`);
  const proc = Bun.spawnSync(["bun", "add", ...SECTION_FLAG[section], `${SDK_PKG}@${target}`], {
    cwd,
  });
  if (proc.exitCode !== 0) {
    s.stop("Install failed");
    return { code: "upgrade_failed", message: proc.stderr.toString().trim() || "Install failed." };
  }
  s.stop(`Installed ${SDK_PKG}@${target}`);
  return null;
}

export interface UpgradeOptions {
  /** Version, range or dist-tag to move to in a standalone project. Default: the newest of the installed major. */
  to?: string;
}

async function buildsClean(cwd: string): Promise<boolean> {
  const result = await runBuild(cwd);
  printResult(result);
  return exitCode(result) !== 1;
}

const done: CommandResult = { items: [] };

const buildFailed = (message: string): CommandResult => ({
  refusal: { code: "build_failed", message },
  items: [],
});

export async function runUpgrade(
  cwd: string,
  options: UpgradeOptions = {},
): Promise<CommandResult> {
  const pkgPath = resolve(cwd, "package.json");
  if (!existsSync(pkgPath)) {
    return {
      refusal: { code: "not_a_project", message: "No package.json found in current directory." },
      items: [],
    };
  }

  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as PackageManifest;
  const section = sdkDependencySection(pkg);
  const currentVersion = section ? pkg[section]?.[SDK_PKG] : undefined;

  if (!section || !currentVersion) {
    return {
      refusal: {
        code: "upgrade_failed",
        message: "@glasshome/widget-sdk is not listed in dependencies or peerDependencies.",
      },
      items: [],
    };
  }

  log.info(`Current @glasshome/widget-sdk version: ${currentVersion}`);

  const install = findInstallRoot(cwd);
  const monorepoRoot = install.workspace ? install.root : null;

  if (monorepoRoot) {
    // Workspace mode: read SDK version from workspace, sync with bun install
    const sdkVersion = findWorkspaceSdkVersion(monorepoRoot);

    if (!sdkVersion) {
      log.warn(
        "Could not find @glasshome/widget-sdk in the workspace. Run `bun install` from the monorepo root.",
      );
      return done;
    }

    const cleanCurrent = currentVersion.replace(/^[\^~]/, "");
    if (cleanCurrent === sdkVersion) {
      log.success(`Already up to date with workspace SDK (${sdkVersion})`);
      refreshAgentStubs(cwd);
      return done;
    }

    log.info(`Workspace SDK version: ${sdkVersion}`);

    const s = spinner();
    s.start("Syncing workspace dependencies...");
    const installProc = Bun.spawnSync(["bun", "install"], { cwd: monorepoRoot });
    if (installProc.exitCode !== 0) {
      s.stop("Install failed");
      return {
        refusal: {
          code: "upgrade_failed",
          message: installProc.stderr.toString().trim() || "Install failed.",
        },
        items: [],
      };
    }
    s.stop("Dependencies synced");

    refreshAgentStubs(cwd);
    moveManifestsToMajor(cwd, getInstalledSdkVersion(cwd) ?? sdkVersion);

    log.info("Checking compatibility...");
    const valid = await buildsClean(cwd);
    if (valid) {
      log.success(`Synced with workspace @glasshome/widget-sdk@${sdkVersion}`);
    } else {
      return buildFailed(`Synced to ${sdkVersion}, but the build found errors above.`);
    }
    return done;
  }

  const before = getInstalledSdkVersion(cwd);
  const major = before ? semver.major(before) : null;
  const target = options.to ?? (major === null ? "latest" : `^${Math.max(major, BUILT_SDK_MAJOR)}`);
  const bumpRefusal = bumpSdkDependency(cwd, section, target);
  if (bumpRefusal) return { refusal: bumpRefusal, items: [] };

  const installed = getInstalledSdkVersion(cwd);
  if (!installed) {
    log.warn("No @glasshome/widget-sdk installed here.");
    return done;
  }
  refreshAgentStubs(cwd);
  moveManifestsToMajor(cwd, installed);
  const valid = await buildsClean(cwd);
  if (valid) {
    log.success(`Upgraded to @glasshome/widget-sdk@${installed}`);
  } else {
    return buildFailed(`Upgraded to ${installed}, but the build found errors above.`);
  }
  return done;
}
