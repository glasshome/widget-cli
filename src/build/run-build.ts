import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { WidgetManifest } from "@glasshome/widget-contract";
import type { CliRefusal } from "../cli/codes";
import type { CommandResult, ReportItem } from "../cli/report";
import { emitCatalogs } from "../utils/catalogs";
import { discoverWidgets, distPaths, formatBytes } from "../utils/manifest";
import { withQuietStdout } from "../utils/quiet";
import { emitFiles } from "../utils/sidecars";
import { resolveTypescript, runTypecheck } from "../utils/typecheck";
import { projectSdkRefusal } from "../utils/widget-build";
import {
  commandCalls,
  deriveCapabilities,
  entityQueries,
  hassCalls,
  homeReads,
  sheetRows,
} from "./derive-capabilities";
import { projectCompilerCap } from "./compiler-cap";
import { UPGRADE_HINT } from "./vite/upgrade-command";
import { checkManifest, checkWidget, sharedFolders } from "./checks";
import { buildWidgets } from "./vite";
import { generateRegistry } from "./vite/discover";
import type { IntrospectSession } from "./vite/introspect-session";
import { finding } from "./rules";
import { widgetCssItems } from "./css-reads";
import { READABLE_CSS } from "@glasshome/widget-contract/widget-surface";

export interface BuildOptions {
  only?: string[];
  session?: IntrospectSession;
}

export interface BuiltWidget {
  name: string;
  dir: string;
  manifest: WidgetManifest;
  files: string[];
  bytes: number;
  cssBytes: number;
  shared: string[];
}

export interface BuildResult extends CommandResult {
  widgets: BuiltWidget[];
}

interface BuildDeps {
  resolveTypescript: (cwd: string) => string | null;
}

const TSC_LINE = /^(.+?)\((\d+),\d+\): error (TS\d+: .*)$/;

function compilerItems(output: string): ReportItem[] {
  const items: ReportItem[] = [];
  for (const line of output.split("\n")) {
    const match = TSC_LINE.exec(line.trim());
    const last = items.at(-1);
    if (match?.[1] && match[2] && match[3]) {
      const place = { file: match[1], line: Number(match[2]) };
      items.push(finding("CHECK-types", place, match[3]));
    } else if (/^\s/.test(line) && last) {
      last.message = `${last.message}\n${line.trim()}`;
    } else if (line.trim() !== "") {
      items.push(finding("CHECK-types", { file: "." }, line.trim()));
    }
  }
  return items;
}

const TYPECHECK_REFUSALS: Record<"typescript_missing" | "tsconfig_missing", CliRefusal> = {
  typescript_missing: {
    code: "typescript_missing",
    message: "TypeScript is not installed in this project, so its types cannot be checked.",
    next: "bun add -d typescript",
  },
  tsconfig_missing: {
    code: "tsconfig_missing",
    message: "This project has no tsconfig.json, so its types cannot be checked.",
  },
};

function typecheck(cwd: string, deps: BuildDeps): BuildResult | null {
  const result = runTypecheck(cwd, undefined, deps.resolveTypescript);
  switch (result.status) {
    case "ok":
      return null;
    case "failed": {
      const items = compilerItems(result.output);
      const solid1 = items.some((item) => /TS2307.*'solid-js\/(web|store)'/.test(item.message));
      const refusal: CliRefusal = {
        code: "typecheck_failed",
        message: `The compiler found ${items.length} type error(s).${solid1 ? ` ${UPGRADE_HINT}` : ""}`,
      };
      return { refusal, items, widgets: [] };
    }
    case "typescript_missing":
    case "tsconfig_missing":
      return { refusal: TYPECHECK_REFUSALS[result.status], items: [], widgets: [] };
    default: {
      const never: never = result;
      return never;
    }
  }
}

async function bundle(
  cwd: string,
  options: BuildOptions,
): Promise<{ refusal: CliRefusal } | { shared: Record<string, string[]> }> {
  const before = process.cwd();
  try {
    process.chdir(cwd);
    const shared = await withQuietStdout(() =>
      buildWidgets({ root: cwd, srcDir: "src", outDir: "dist", ...options }),
    );
    return { shared };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { refusal: { code: "build_failed", message } };
  } finally {
    process.chdir(before);
  }
}

function distFiles(dir: string): string[] {
  const files: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at)) {
      const path = join(at, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(relative(dir, path).split(sep).join("/"));
    }
  };
  walk(dir);
  return files.filter((file) => file !== "manifest.json").sort();
}

const sizeOf = (path: string) => (existsSync(path) ? statSync(path).size : 0);

function finishWidget(
  cwd: string,
  name: string,
  manifest: WidgetManifest,
  sharedFiles: string[],
): BuiltWidget {
  const shared = sharedFolders(sharedFiles);
  emitCatalogs(cwd, { name, manifest }, shared, sharedFiles);
  emitFiles(cwd, { name });
  const paths = distPaths(cwd, name);
  return {
    name,
    dir: paths.dir,
    manifest,
    files: distFiles(paths.dir),
    bytes: sizeOf(paths.js),
    cssBytes: sizeOf(paths.css),
    shared,
  };
}

/** Writes the grants the widget's code needs into its built manifest, keeping the author's narrowing. */
function writeDerivedCapabilities(cwd: string, name: string): ReportItem[] {
  const path = join(cwd, "dist", name, "manifest.json");
  if (!existsSync(path)) return [];
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return [];
  }
  const widgetDir = join(cwd, "src", name);
  const derived = deriveCapabilities({
    schema: manifest.schema as Record<string, unknown> | undefined,
    calls: commandCalls(widgetDir),
    reads: [...new Set(homeReads(widgetDir).map((read) => read.field))],
    queried: entityQueries(widgetDir),
    hass: hassCalls(widgetDir),
    sheet: sheetRows(widgetDir),
    widgetFile: `src/${name}/index.tsx`,
    authored: Array.isArray(manifest.capabilities) ? manifest.capabilities : [],
  });
  writeFileSync(
    path,
    `${JSON.stringify({ ...manifest, capabilities: derived.capabilities }, null, 2)}\n`,
  );
  return derived.items;
}

/** Typechecks, bundles, writes catalogs and files, and checks what it built; prints nothing. */
export async function runBuild(
  cwd: string,
  options: BuildOptions = {},
  deps: BuildDeps = { resolveTypescript },
): Promise<BuildResult> {
  const refusedSdk = projectSdkRefusal(cwd);
  if (refusedSdk) return { refusal: refusedSdk, items: [], widgets: [] };

  const available = discoverWidgets(cwd);
  const unknown = options.only?.filter((name) => !available.includes(name)) ?? [];
  if (unknown.length > 0) {
    const refusal: CliRefusal = {
      code: "widget_not_found",
      message: `No widget named ${unknown.join(", ")}. Available: ${available.join(", ") || "none"}.`,
    };
    return { refusal, items: [], widgets: [] };
  }

  const refusedTypes = typecheck(cwd, deps);
  if (refusedTypes) return refusedTypes;

  const cappedCompiler = projectCompilerCap(cwd);
  if (cappedCompiler) return { refusal: cappedCompiler, items: [], widgets: [] };

  const bundled = await bundle(cwd, options);
  if ("refusal" in bundled) return { refusal: bundled.refusal, items: [], widgets: [] };

  const names = options.only ?? available;

  const items: ReportItem[] = [];
  const widgets: BuiltWidget[] = [];
  for (const name of names) {
    items.push(...writeDerivedCapabilities(cwd, name));
    const read = checkManifest(cwd, name);
    if (!read.ok) {
      items.push(read.item);
      continue;
    }
    const sharedFiles = bundled.shared[name] ?? [];
    const found = checkWidget(cwd, name, read.manifest, sharedFiles);
    found.push(...widgetCssItems(cwd, name, READABLE_CSS));
    items.push(...found);
    if (found.every((item) => item.status !== "error")) {
      widgets.push(finishWidget(cwd, name, read.manifest, sharedFiles));
    }
  }
  await withQuietStdout(async () => generateRegistry(join(cwd, "src"), join(cwd, "dist")));
  return { items, widgets };
}

export function builtLine(widget: BuiltWidget): string {
  const css = widget.cssBytes > 0 ? `  ${formatBytes(widget.cssBytes)} css` : "";
  return `${widget.name}  ${formatBytes(widget.bytes)} js${css}`;
}
