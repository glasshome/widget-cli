import { join } from "node:path";

export interface WidgetDistPaths {
  dir: string;
  js: string;
  css: string;
  manifest: string;
}

/** `<outDir>/<w>/` holds one widget's bundle, stylesheet, manifest, chunks and sidecars. */
export function widgetDistPaths(outDir: string, name: string): WidgetDistPaths {
  const dir = join(outDir, name);
  return {
    dir,
    js: join(dir, "index.js"),
    css: join(dir, "index.css"),
    manifest: join(dir, "manifest.json"),
  };
}

export const registryBundleUrl = (name: string): string => `./${name}/index.js`;

/** The widget a registry `bundleUrl` points into. */
export function bundleUrlSlug(bundleUrl: string): string {
  const slug = /^\.\/([^/]+)\/index\.js$/.exec(bundleUrl)?.[1];
  if (!slug) {
    throw new Error(
      `dist/registry.json names ${bundleUrl}, which is no dist/<widget>/index.js. Run \`bun run build\` again.`,
    );
  }
  return slug;
}
