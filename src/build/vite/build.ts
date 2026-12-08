import { existsSync, mkdirSync, rmSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import solid from "@solidjs/vite-plugin";
import type { InlineConfig, Plugin } from "vite";
import { catalogImportPlugin } from "./catalog-import";
import { derivedMessagesPlugin } from "./derived-messages";
import { discoverWidgets, generateRegistry, isSharedFolder } from "./discover";
import {
  guestSurfaceGuard,
  isWidgetExternal,
  hostImportGuard,
  syncLayerImportGuard,
  uiImportGuard,
} from "./import-guards";
import type { IntrospectSession } from "./introspect-session";
import { installedSdk, writePublishedManifest } from "./published-manifest";
import { checkBuiltWidget } from "./schema-guard";
import { buildOnlyTailwind, createWidgetBuildEntry, widgetCssConfig } from "./tailwind-entry";
import { assertWorkspaceDistsFresh } from "./workspace-dists";

/** The shared-folder source files under `srcDir` that the built bundle holds, as paths relative to `srcDir`. */
function sharedPath(id: string, srcDir: string): string | undefined {
  const path = relative(srcDir, id.split("?")[0] ?? id);
  const folder = path.split(sep)[0];
  const shared = folder && !folder.startsWith(".") && path.includes(sep) && isSharedFolder(folder);
  return shared ? path.split(sep).join("/") : undefined;
}

function sharedFilesOf(output: Awaited<ReturnType<typeof import("vite").build>>, srcDir: string) {
  const outputs = Array.isArray(output) ? output : "output" in output ? [output] : [];
  const ids = outputs
    .flatMap((built) => built.output)
    .flatMap((item) => (item.type === "chunk" ? item.moduleIds : []));
  const files = ids.flatMap((id) => sharedPath(id, srcDir) ?? []);
  return [...new Set(files)].sort();
}

function prepareOutDir(outDir: string, only: readonly string[] | undefined): void {
  if (!only && existsSync(outDir)) rmSync(outDir, { recursive: true });
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
}

export interface BuildWidgetsOptions {
  /** Project root the other paths resolve against (default: the working directory) */
  root?: string;
  /** Directory containing widget subdirectories (default: "src") */
  srcDir?: string;
  /** Output directory for built bundles and registry (default: "dist") */
  outDir?: string;
  /** Additional Vite plugins to apply to each widget build */
  plugins?: Plugin[];
  /** Extra Vite config merged into each widget build */
  viteConfig?: InlineConfig;
  /** Build only these widget names (subdirectory names). Skips full clean. */
  only?: string[];
  /** Persistent introspection worker to reuse across rebuilds. */
  session?: IntrospectSession;
}

/**
 * Build each widget as a separate Vite invocation so shared code is inlined
 * into each bundle (no chunk splitting), then write its published manifest to
 * `<outDir>/<w>/manifest.json`.
 */
export async function buildWidgets(
  options?: BuildWidgetsOptions,
): Promise<Record<string, string[]>> {
  const { build } = await import("vite");

  const root = resolve(options?.root ?? process.cwd());
  const srcDir = resolve(root, options?.srcDir ?? "src");
  const outDir = resolve(root, options?.outDir ?? "dist");

  let widgets = discoverWidgets(srcDir);
  if (widgets.length === 0) {
    console.warn("[glasshome-widgets] No widgets found in", srcDir);
    return {};
  }

  if (options?.only) {
    const subset = new Set(options.only);
    widgets = widgets.filter((w) => subset.has(w.name));
  }

  const sdk = installedSdk(root);
  assertWorkspaceDistsFresh(root, sdk.dir);

  // Full clean only when building everything; incremental keeps existing bundles
  prepareOutDir(outDir, options?.only);

  // Shared by every build below: a file that N widgets import is warned about once.
  const uiImportWarned = new Set<string>();

  const shared: Record<string, string[]> = {};
  for (const widget of widgets) {
    const output = await build({
      configFile: false,
      root,
      plugins: [
        ...buildOnlyTailwind(),
        ...solid({ dev: false, refresh: false }),
        ...(options?.plugins ?? []),
        derivedMessagesPlugin(widget.entry),
        catalogImportPlugin(),
        syncLayerImportGuard(),
        hostImportGuard(),
        uiImportGuard(uiImportWarned, sdk.version),
        guestSurfaceGuard(),
      ],
      ...options?.viteConfig,
      css: { ...options?.viteConfig?.css, ...widgetCssConfig() },
      build: {
        lib: {
          entry: createWidgetBuildEntry(root, widget.name, widget.entry, srcDir, sdk.version),
          formats: ["es"],
          fileName: () => `${widget.name}/index.js`,
          // Widget CSS ships as a separate asset (adopted by the host's
          // shadow root), never inlined into the JS bundle.
          cssFileName: `${widget.name}/index`,
        },
        rollupOptions: {
          external: isWidgetExternal,
          output: { codeSplitting: false },
        },
        outDir,
        emptyOutDir: false,
        copyPublicDir: false,
        ...options?.viteConfig?.build,
      },
      logLevel: "warn",
    });
    shared[widget.name] = sharedFilesOf(output, srcDir);
    const definition = await checkBuiltWidget({
      outDir,
      name: widget.name,
      session: options?.session,
    });
    if (definition) writePublishedManifest({ root, outDir, name: widget.name, sdk, definition });
  }

  generateRegistry(srcDir, outDir);
  return shared;
}
