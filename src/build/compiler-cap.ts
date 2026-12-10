import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { WIDGET_SURFACE_V2, type WidgetSurface } from "@glasshome/widget-contract/widget-surface";
import semver from "semver";
import type { CliRefusal } from "../cli/codes";

function resolveFrom(base: string, id: string): string | null {
  try {
    return createRequire(base).resolve(id);
  } catch {
    return null;
  }
}

function versionAt(path: string): string {
  return JSON.parse(readFileSync(path, "utf-8")).version;
}

/** The `@solidjs/compiler` version the project's SDK, then its `@solidjs/vite-plugin`, resolves. */
export function resolvedCompilerVersion(projectDir: string): string {
  const sdk = resolveFrom(join(projectDir, "package.json"), "@glasshome/widget-sdk/package.json");
  const bases = [sdk, join(projectDir, "package.json"), import.meta.filename].filter(
    (base): base is string => base !== null,
  );
  for (const base of bases) {
    const direct = resolveFrom(base, "@solidjs/compiler/package.json");
    if (direct) return versionAt(direct);
    const plugin = resolveFrom(base, "@solidjs/vite-plugin/package.json");
    const viaPlugin = plugin && resolveFrom(plugin, "@solidjs/compiler/package.json");
    if (viaPlugin) return versionAt(viaPlugin);
  }
  throw new Error("No @solidjs/compiler found for this project. Run `bun install` first.");
}

const majorMinor = (version: string) => `${semver.major(version)}.${semver.minor(version)}`;
const minorOrdinal = (version: string) => semver.major(version) * 1e6 + semver.minor(version);

/** A refusal when the compiler's major.minor is above the served `@solidjs/web`'s. */
export function compilerCap(compiler: string, servedWeb: string): CliRefusal | null {
  if (minorOrdinal(compiler) <= minorOrdinal(servedWeb)) return null;
  return {
    code: "compiler_above_cap",
    message: `@solidjs/compiler ${compiler} is newer than the Solid ${majorMinor(servedWeb)} the host serves (@solidjs/web ${servedWeb}).`,
    next: "Update @glasshome/widget-sdk.",
  };
}

const SERVED_SOLID = (WIDGET_SURFACE_V2 as WidgetSurface & { solid: Record<string, string> }).solid;

export function projectCompilerCap(projectDir: string): CliRefusal | null {
  try {
    return compilerCap(resolvedCompilerVersion(projectDir), SERVED_SOLID["@solidjs/web"] ?? "");
  } catch (err) {
    return { code: "build_failed", message: err instanceof Error ? err.message : String(err) };
  }
}
