import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { deprecations } from "@glasshome/widget-sdk/deprecations";
import type { ReportItem } from "../cli/report";
import { type BuildRuleId, finding } from "../build/rules";
import { discoverWidgets } from "./manifest";

/**
 * Source-level deprecation lint. Scans widget `.ts`/`.tsx`/`.css` for deprecated API usage
 * (driven by the SDK deprecation registry), direct `zod` imports and browser storage, printing the
 * removal timeline. Warnings only: never blocks a build until the deprecated path is
 * actually removed. Runs on `build`, `connect`, `preview` and `publish`.
 */

const SOURCE_EXTS = [".ts", ".tsx", ".css"];
const ZOD_IMPORT = /\bfrom\s+["']zod["']/;
const RAW_STORAGE = /\b(?:localStorage|sessionStorage)\b/;

const LOCALE_RULES: { pattern: RegExp; rule: BuildRuleId }[] = [
  {
    pattern:
      /\.toLocale(?:(?:Date|Time)?String|(?:Upper|Lower)Case)\(\s*(?:(?:undefined|\[\s*\])\s*)?[,)]/,
    rule: "LINT-locale-string",
  },
  {
    pattern: /\bIntl\.\w+\(\s*(?:(?:undefined|\[\s*\])\s*)?[,)](?!\.resolvedOptions)/,
    rule: "LINT-locale-intl",
  },
  { pattern: /\.localeCompare\((?:[^,]*\)|[^,]*,\s*undefined\b)/, rule: "LINT-locale-compare" },
  {
    pattern:
      /\b(?:parseFloat|Number)\(\s*(?:\w+\.)?format(?:Number|Date|Relative|Temperature|Value)\(/,
    rule: "LINT-format-parse",
  },
];

const REGISTRY_RULES: Record<string, BuildRuleId> = {
  "iconify-icon": "LINT-icon-import",
  "direct-ui-import": "LINT-ui-import",
};

export function widgetSourceFiles(cwd: string, widget: string): string[] {
  const dir = resolve(cwd, "src", widget);
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const p = join(d, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (SOURCE_EXTS.some((e) => entry.endsWith(e))) out.push(p);
    }
  };
  walk(dir);
  return out;
}

const registryMatchers = deprecations
  .filter((d) => d.sourcePattern && REGISTRY_RULES[d.id])
  .map((d) => ({
    rule: REGISTRY_RULES[d.id] as BuildRuleId,
    re: new RegExp(d.sourcePattern as string),
  }));

function lintWidgetSource(cwd: string, widget: string): ReportItem[] {
  const items: ReportItem[] = [];
  for (const file of widgetSourceFiles(cwd, widget)) {
    const rel = relative(cwd, file);
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((text, i) => {
      const place = { file: rel, line: i + 1 };
      for (const { rule, re } of registryMatchers) {
        if (re.test(text)) items.push(finding(rule, place));
      }
      if (ZOD_IMPORT.test(text)) items.push(finding("LINT-zod-import", place));
      for (const { pattern, rule } of LOCALE_RULES) {
        if (pattern.test(text)) items.push(finding(rule, place));
      }
      if (RAW_STORAGE.test(text)) items.push(finding("LINT-raw-storage", place));
    });
  }
  return items;
}

export function lintSource(cwd: string, widgets?: string[]): ReportItem[] {
  const targets = widgets ?? discoverWidgets(cwd);
  return targets.flatMap((w) => lintWidgetSource(cwd, w));
}
