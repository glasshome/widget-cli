import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { READABLE_CSS } from "@glasshome/widget-contract/widget-surface";
import type { ReportItem } from "../cli/report";
import { widgetSourceFiles } from "../utils/lint-source";
import { finding } from "./rules";

interface CssRef {
  name: string;
  file: string;
  line: number;
}

interface CssScan {
  reads: CssRef[];
  writes: CssRef[];
}

const READS = [/var\(\s*(--[\w-]+)/g, /getPropertyValue\(\s*["'`](--[\w-]+)["'`]/g];
const WRITES = [
  /(?<![\w-])(--[\w-]+)\s*:/g,
  /setProperty\(\s*["'`](--[\w-]+)["'`]/g,
  /["'`](--[\w-]+)["'`]\s*:/g,
];

function collect(patterns: RegExp[], source: string, file: string): CssRef[] {
  const refs: CssRef[] = [];
  source.split("\n").forEach((text, i) => {
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        if (match[1]) refs.push({ name: match[1], file, line: i + 1 });
      }
    }
  });
  return refs;
}

export function scanCss(source: string, file: string): CssScan {
  return { reads: collect(READS, source, file), writes: collect(WRITES, source, file) };
}

export function cssItems(scan: CssScan, readable: typeof READABLE_CSS): ReportItem[] {
  const written = new Set(scan.writes.map((ref) => ref.name));
  const items: ReportItem[] = [];
  for (const ref of scan.reads) {
    const place = { file: ref.file, line: ref.line };
    if (written.has(ref.name)) continue;
    if (ref.name.startsWith("--_")) {
      items.push(finding("CSS-private", place, `${ref.name} is private to @glasshome/ui.`));
    } else if (
      readable.names.includes(ref.name) ||
      readable.prefixes.some((prefix) => ref.name.startsWith(prefix))
    ) {
      continue;
    } else if (readable.warn.some((prefix) => ref.name.startsWith(prefix))) {
      items.push(finding("CSS-glass", place, `${ref.name} is not a public name and may change.`));
    } else {
      items.push(
        finding("CSS-unreadable", place, `${ref.name} is not a name the host gives a widget.`),
      );
    }
  }
  return items;
}

const CSS_SOURCE = /\.(?:css|tsx?)$/;

export function widgetCssItems(
  cwd: string,
  name: string,
  readable: typeof READABLE_CSS,
): ReportItem[] {
  const scan: CssScan = { reads: [], writes: [] };
  for (const path of widgetSourceFiles(cwd, name)) {
    if (!CSS_SOURCE.test(path)) continue;
    const found = scanCss(readFileSync(path, "utf8"), relative(cwd, path));
    scan.reads.push(...found.reads);
    scan.writes.push(...found.writes);
  }
  return cssItems(scan, readable);
}
