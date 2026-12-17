import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
  formatSchemaError,
  isSidecarLocale,
  KIND_ALIASES,
  nameRefusal,
  publishManifestSchema,
  type WidgetManifest,
} from "@glasshome/widget-contract";
import { DEMO_HOME_IDS, DEMO_HOME_STATES } from "@glasshome/widget-contract/demo-home";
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
import { mergeCatalogs } from "./merge-catalogs";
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
  const { version: _version, ...published } =
    typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
  const parsed = publishManifestSchema.safeParse(published);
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
  const refusal = nameRefusal(manifest.name);
  if (refusal) items.push(finding("CHECK-name", { file }, `"${manifest.name}": ${refusal.kind}`));
  return items;
}

function localeItems(
  name: string,
  locale: { tag: string; path: string },
  manifest: WidgetManifest,
  english: Catalog,
  mergedEnglish: Catalog,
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
    if (!Object.hasOwn(mergedEnglish, key) && !key.startsWith("manifest.")) {
      items.push(
        finding("CHECK-catalog-key", { file }, `${key} is not in ${localeRel(name, "en")}`),
      );
    }
  }
  return items;
}

function tKeyItems(
  cwd: string,
  name: string,
  sharedFiles: readonly string[],
  english: Catalog,
): ReportItem[] {
  const items: ReportItem[] = [];
  const paths = [
    ...widgetSourceFiles(cwd, name),
    ...sharedFiles.map((f) => resolve(cwd, "src", f)),
  ];
  for (const path of paths) {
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

type ExampleLike = {
  label?: string;
  config?: Record<string, unknown>;
  state?: Record<string, string>;
};

const DEMO_HOME = new Set(DEMO_HOME_IDS);
const domainOf = (id: string) => id.split(".")[0] ?? id;
const kindOf = (domain: string) => KIND_ALIASES[domain] ?? domain;

type EntityRef = { id: string; domain: string };

function idsAtDomain(domain: string, value: unknown): EntityRef[] {
  const refs: EntityRef[] = [];
  for (const id of Array.isArray(value) ? value : [value]) {
    if (typeof id === "string" && id !== "") refs.push({ id, domain });
  }
  return refs;
}

function idsInObject(schema: Record<string, unknown>, fields: Record<string, unknown>) {
  const refs: EntityRef[] = [];
  const variants = [schema, ...((schema.oneOf ?? schema.anyOf ?? []) as unknown[])];
  for (const variant of variants) {
    const props = (variant as { properties?: Record<string, unknown> }).properties ?? {};
    for (const [key, child] of Object.entries(props)) refs.push(...entityIds(child, fields[key]));
  }
  return refs;
}

function entityIds(node: unknown, value: unknown): EntityRef[] {
  if (typeof node !== "object" || node === null) return [];
  const schema = node as Record<string, unknown>;
  if (typeof schema.domain === "string") return idsAtDomain(schema.domain, value);
  if (Array.isArray(value)) return value.flatMap((item) => entityIds(schema.items, item));
  if (typeof value === "object" && value !== null) {
    return idsInObject(schema, value as Record<string, unknown>);
  }
  return [];
}

/** Every id an example's config puts in an entity field that the demo home does not have. */
export function exampleIdItems(
  widget: string,
  examples: readonly ExampleLike[],
  schema: unknown,
): ReportItem[] {
  const file = `src/${widget}/index.tsx`;
  return examples.flatMap((example) => {
    const seen = new Set<string>();
    return entityIds(schema, example.config)
      .filter(({ id }) => !DEMO_HOME.has(id) && !seen.has(id) && seen.add(id))
      .map(({ id, domain }) => {
        const suggestion = DEMO_HOME_IDS.find((demo) => kindOf(domainOf(demo)) === kindOf(domain));
        return finding(
          "CHECK-example-id",
          { file },
          `Example ${example.label ?? widget} names ${id}, which the demo home does not have.`,
          suggestion
            ? `Use an id from the demo home, such as ${suggestion}.`
            : "Use an id from the demo home.",
        );
      });
  });
}

function stateItem(name: string, id: string, word: string): [string, string] | null {
  const words = DEMO_HOME_STATES[id];
  if (!DEMO_HOME.has(id)) {
    return [
      `${name} sets ${id}, which the demo home does not have.`,
      "Use an id from the demo home.",
    ];
  }
  if (!words) {
    return [
      `${name} sets ${id}, which takes no state.`,
      "Set a light, switch, fan, cover, lock, climate, water heater or media player.",
    ];
  }
  if (!words.includes(word))
    return [`${name} sets ${id} to "${word}".`, `Use one of: ${words.join(", ")}.`];
  return null;
}

/** Every device an example's state sets that the demo home cannot rest in that word. */
export function exampleStateItems(widget: string, examples: readonly ExampleLike[]): ReportItem[] {
  const file = `src/${widget}/index.tsx`;
  return examples.flatMap((example) =>
    Object.entries(example.state ?? {}).flatMap(([id, word]) => {
      const item = stateItem(`Example ${example.label ?? widget}`, id, word);
      return item ? [finding("CHECK-example-state", { file }, item[0], item[1])] : [];
    }),
  );
}

export const sharedFolders = (files: readonly string[]): string[] => [
  ...new Set(files.map((file) => file.split("/")[0] ?? file)),
];

function sharedEnglish(cwd: string, folders: readonly string[]) {
  const items: ReportItem[] = [];
  const catalogs = folders.map((folder) => {
    const file = localeRel(folder, "en");
    const path = resolve(cwd, file);
    if (!existsSync(path)) return { folder, catalog: {} };
    const read = readCatalog(path, file);
    items.push(...read.items);
    return { folder, catalog: read.catalog };
  });
  return { catalogs, items };
}

/** The catalog, name and t() checks of one built widget, over its own catalog and those of the shared folders it imports from. */
export function checkWidget(
  cwd: string,
  name: string,
  manifest: WidgetManifest,
  sharedFiles: readonly string[] = [],
): ReportItem[] {
  const shared = sharedFolders(sharedFiles);
  const enPath = resolve(cwd, localeRel(name, "en"));
  const en = existsSync(enPath)
    ? readCatalog(enPath, localeRel(name, "en"))
    : { catalog: {}, items: [] };
  const sharedEn = sharedEnglish(cwd, shared);
  const merged = mergeCatalogs(name, en.catalog, sharedEn.catalogs);
  return [
    ...en.items,
    ...sharedEn.items,
    ...merged.items,
    ...manifestTextItems(name, manifest, en.catalog),
    ...exampleIdItems(name, manifest.examples ?? [], manifest.schema),
    ...exampleStateItems(name, manifest.examples ?? []),
    ...localeFiles(resolve(cwd, "src", name, "locales")).flatMap((locale) =>
      localeItems(name, locale, manifest, en.catalog, merged.catalog),
    ),
    ...tKeyItems(cwd, name, sharedFiles, merged.catalog),
  ];
}
