import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isSidecarLocale } from "@glasshome/widget-contract";
import { reservedKeys } from "@glasshome/widget-contract/catalog-reserved";
import { parseCatalog } from "@glasshome/widget-contract/i18n";
import type { BuiltWidget } from "../build/run-build";
import { mergeCatalogs } from "../build/merge-catalogs";
import { sharedKeyFilter } from "../build/shared-keys";
import { distPaths } from "./manifest";

export interface LocaleFile {
  tag: string;
  path: string;
}

export function localeFiles(dir: string): LocaleFile[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .filter(
      (file) =>
        file.endsWith(".json") && !file.endsWith(".hash.json") && !file.endsWith(".pins.json"),
    )
    .map((file) => ({ tag: file.slice(0, -".json".length), path: join(dir, file) }));
}

export function builtLocaleFiles(distDir: string, slug: string): LocaleFile[] {
  return localeFiles(join(distDir, slug, "locales")).filter((file) => isSidecarLocale(file.tag));
}

function readAuthorCatalog(cwd: string, folder: string, tag: string): Record<string, string> {
  const path = resolve(cwd, "src", folder, "locales", `${tag}.json`);
  if (!existsSync(path)) return {};
  assertCatalog(cwd, path);
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
}

function assertCatalog(cwd: string, path: string): void {
  const parsed = parseCatalog(readFileSync(path, "utf8"));
  if (!parsed.ok) {
    throw new Error(`${relative(cwd, path)} does not parse: ${JSON.stringify(parsed.error)}`);
  }
}

function sidecarTags(cwd: string, folders: readonly string[]): string[] {
  const tags = new Set(["en"]);
  for (const folder of folders) {
    for (const { tag } of localeFiles(resolve(cwd, "src", folder, "locales"))) {
      if (isSidecarLocale(tag)) tags.add(tag);
    }
  }
  return [...tags];
}

/** Emits the widget's catalog per language: its own over the catalogs of the shared folders it imports. */
export function emitCatalogs(
  cwd: string,
  widget: Pick<BuiltWidget, "name" | "manifest">,
  shared: readonly string[] = [],
  sharedFiles: readonly string[] = [],
): void {
  const keep = sharedKeyFilter(cwd, widget.name, sharedFiles);
  const out = join(distPaths(cwd, widget.name).dir, "locales");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const tag of sidecarTags(cwd, [widget.name, ...shared])) {
    const { catalog } = mergeCatalogs(
      widget.name,
      readAuthorCatalog(cwd, widget.name, tag),
      shared.map((folder) => ({ folder, catalog: readAuthorCatalog(cwd, folder, tag) })),
      tag,
      keep,
    );
    const body = tag === "en" ? { ...catalog, ...reservedKeys(widget.manifest) } : catalog;
    writeFileSync(join(out, `${tag}.json`), `${JSON.stringify(body, null, 2)}\n`);
  }
}
