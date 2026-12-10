import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WidgetManifest as PublishedManifest } from "@glasshome/widget-contract";
import semver from "semver";
import { type WidgetDistPaths, widgetDistPaths } from "../build/vite/dist-layout";
import { getInstalledSdkVersion } from "./sdk-version";

export type WidgetManifest = PublishedManifest & { version?: string };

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

export function distPaths(cwd: string, name: string): WidgetDistPaths {
  return widgetDistPaths(resolve(cwd, "dist"), name);
}
