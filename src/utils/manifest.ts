import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type { WidgetManifest as PublishedManifest } from "@glasshome/widget-contract";
import semver from "semver";
import { type WidgetDistPaths, widgetDistPaths } from "../build/vite/dist-layout";
import { getInstalledSdkVersion } from "./sdk-version";

export type WidgetManifest = PublishedManifest & { version?: string };

export interface Registry {
  version: number;
  generatedAt: string;
  baseUrl: string;
  widgets: Array<WidgetManifest & { bundleUrl: string }>;
}

export interface BundleInfo {
  raw: number;
  gzip: number;
  text: string;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// Multi-widget helpers
// ---------------------------------------------------------------------------

/**
 * A widget is `src/<w>/index.tsx`, as the SDK 2 build discovers it; `common` and any
 * `_`-prefixed folder hold shared code. Without SDK 2 installed, it also needs its `manifest.json`.
 */
export function discoverWidgets(cwd: string): string[] {
  const srcDir = resolve(cwd, "src");
  if (!existsSync(srcDir)) return [];
  const version = getInstalledSdkVersion(cwd);
  const keys =
    version && semver.major(version) >= 2 ? ["index.tsx"] : ["index.tsx", "manifest.json"];

  return readdirSync(srcDir)
    .sort()
    .filter((entry) => {
      if (entry === "common" || entry.startsWith("_")) return false;
      const dir = join(srcDir, entry);
      return statSync(dir).isDirectory() && keys.every((key) => existsSync(join(dir, key)));
    });
}

/** Read a single widget's manifest.json from its source directory. */
export function readManifest(cwd: string, widgetName: string): WidgetManifest {
  const manifestPath = resolve(cwd, "src", widgetName, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`No manifest.json found at src/${widgetName}/manifest.json`);
  }
  return JSON.parse(readFileSync(manifestPath, "utf-8"));
}

/** Write a manifest.json to a widget's source directory. */
export function writeManifest(cwd: string, widgetName: string, manifest: WidgetManifest): void {
  const manifestPath = resolve(cwd, "src", widgetName, "manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Read dist/registry.json if it exists. */
export function readRegistry(cwd: string): Registry | null {
  const registryPath = resolve(cwd, "dist", "registry.json");
  if (!existsSync(registryPath)) return null;
  return JSON.parse(readFileSync(registryPath, "utf-8"));
}

export function distPaths(cwd: string, name: string): WidgetDistPaths {
  return widgetDistPaths(resolve(cwd, "dist"), name);
}

/** Get bundle info for a specific widget from the dist/ directory. */
export function getWidgetBundleInfo(cwd: string, widgetName: string): BundleInfo {
  const { js } = distPaths(cwd, widgetName);
  if (!existsSync(js)) {
    throw new Error(`dist/${widgetName}/index.js not found. Run \`bun run build\` first.`);
  }
  const text = readFileSync(js, "utf-8");
  const raw = Buffer.byteLength(text, "utf-8");
  const gzip = gzipSync(text).byteLength;
  return { raw, gzip, text };
}
