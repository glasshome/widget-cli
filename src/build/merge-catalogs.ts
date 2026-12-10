import type { ReportItem } from "../cli/report";
import { finding } from "./rules";

type Catalog = Record<string, string>;

export interface SharedCatalog {
  folder: string;
  catalog: Catalog;
}

const catalogFile = (folder: string, locale: string) => `src/${folder}/locales/${locale}.json`;

/** A widget's own catalog laid over the catalogs of the shared folders it imports. */
export function mergeCatalogs(
  widget: string,
  own: Catalog,
  shared: readonly SharedCatalog[],
  locale = "en",
  keep: (key: string) => boolean = () => true,
): { catalog: Catalog; items: ReportItem[] } {
  const items: ReportItem[] = [];
  const owner = new Map(Object.keys(own).map((key) => [key, widget]));
  const catalog: Catalog = { ...own };
  for (const { folder, catalog: sharedCatalog } of shared) {
    for (const [key, text] of Object.entries(sharedCatalog)) {
      const file = catalogFile(folder, locale);
      if (key.startsWith("manifest.")) {
        items.push(finding("CHECK-shared-manifest", { file }, `${key} is in ${file}.`));
        continue;
      }
      const first = owner.get(key);
      if (first !== undefined) {
        const message = `${key} is in ${catalogFile(first, locale)} and ${file}.`;
        items.push(finding("CHECK-key-clash", { file: catalogFile(widget, locale) }, message));
        continue;
      }
      owner.set(key, folder);
      if (keep(key)) catalog[key] = text;
    }
  }
  return { catalog, items };
}
