import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  formatSchemaError,
  isSidecarLocale,
  nameRefusal,
  type WidgetManifest,
  widgetManifestSchema,
} from "@glasshome/widget-contract";
import { parseCatalog } from "@glasshome/widget-contract/i18n";
import {
  reservedKeysLeftOut,
  reservedLocaleRefusals,
  reservedRefusals,
} from "@glasshome/widget-contract/catalog-reserved";
import type { ReportItem } from "../cli/report";
import { localeFiles } from "../utils/catalogs";
import { widgetSourceFiles } from "../utils/lint-source";
import { findTCalls } from "../utils/t-calls";
import { finding } from "./rules";

type Catalog = Record<string, string>;

const localeRel = (name: string, tag: string) => `src/${name}/locales/${tag}.json`;
const manifestRel = (name: string) => `dist/${name}/manifest.json`;

export function checkManifest(
  cwd: string,
  name: string,
): { ok: true; manifest: WidgetManifest } | { ok: false; item: ReportItem } {
  const file = manifestRel(name);
  const path = resolve(cwd, file);
  if (!existsSync(path)) {
    return { ok: false, item: finding("CHECK-manifest", { file }, "the build wrote no manifest") };
  }
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, item: finding("CHECK-manifest", { file }, message) };
  }
  const parsed = widgetManifestSchema.safeParse(json);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  return {
    ok: false,
    item: finding("CHECK-manifest", { file }, formatSchemaError(parsed.error)),
  };
}

function readCatalog(path: string, file: string): { catalog: Catalog; items: ReportItem[] } {
  const parsed = parseCatalog(readFileSync(path, "utf8"));
  if (parsed.ok) return { catalog: Object.fromEntries(parsed.value), items: [] };
  const message = `does not parse: ${JSON.stringify(parsed.error)}`;
  return { catalog: {}, items: [finding("CHECK-catalog", { file }, message)] };
}

function manifestTextItems(name: string, manifest: WidgetManifest, english: Catalog) {
  const enFile = localeRel(name, "en");
  const file = manifestRel(name);
  const items = reservedRefusals(manifest, english).map((refusal) =>
    finding("CHECK-catalog", { file: enFile }, `reserved key "${refusal.key}": ${refusal.kind}`),
  );
  for (const key of reservedKeysLeftOut(manifest)) {
    items.push(finding("CHECK-reserved-english", { file }, `${key} stays English`));
  }
  const displayName = (manifest as { displayName?: unknown }).displayName;
  for (const value of [manifest.name, displayName]) {
    if (typeof value !== "string") continue;
    const refusal = nameRefusal(value);
    if (refusal) items.push(finding("CHECK-name", { file }, `"${value}": ${refusal.kind}`));
  }
  return items;
}

function localeItems(
  name: string,
  locale: { tag: string; path: string },
  manifest: WidgetManifest,
  english: Catalog,
): ReportItem[] {
  if (locale.tag === "en") return [];
  const file = localeRel(name, locale.tag);
  if (!isSidecarLocale(locale.tag)) {
    return [
      finding("CHECK-catalog", { file }, `"${locale.tag}" is not a language GlassHome ships`),
    ];
  }
  const { catalog, items } = readCatalog(locale.path, file);
  for (const refusal of reservedLocaleRefusals(manifest, catalog)) {
    items.push(
      finding("CHECK-catalog", { file }, `reserved key "${refusal.key}": ${refusal.kind}`),
    );
  }
  for (const key of Object.keys(catalog)) {
    if (!Object.hasOwn(english, key) && !key.startsWith("manifest.")) {
      items.push(
        finding("CHECK-catalog-key", { file }, `${key} is not in ${localeRel(name, "en")}`),
      );
    }
  }
  return items;
}

function tKeyItems(cwd: string, name: string, english: Catalog): ReportItem[] {
  const items: ReportItem[] = [];
  for (const path of widgetSourceFiles(cwd, name)) {
    if (!/\.tsx?$/.test(path)) continue;
    const file = relative(cwd, path);
    for (const call of findTCalls(file, readFileSync(path, "utf8"))) {
      if (call.key === null || Object.hasOwn(english, call.key)) continue;
      const message = `${call.key} is not in ${localeRel(name, "en")}`;
      items.push(finding("CHECK-t-key", { file, line: call.line }, message));
    }
  }
  return items;
}

/** The catalog, name and t() checks of one built widget. */
export function checkWidget(cwd: string, name: string, manifest: WidgetManifest): ReportItem[] {
  const enPath = resolve(cwd, localeRel(name, "en"));
  const en = existsSync(enPath)
    ? readCatalog(enPath, localeRel(name, "en"))
    : { catalog: {}, items: [] };
  return [
    ...en.items,
    ...manifestTextItems(name, manifest, en.catalog),
    ...localeFiles(resolve(cwd, "src", name, "locales")).flatMap((locale) =>
      localeItems(name, locale, manifest, en.catalog),
    ),
    ...tKeyItems(cwd, name, en.catalog),
  ];
}
