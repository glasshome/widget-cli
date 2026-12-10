import { readdirSync } from "node:fs";
import { join } from "node:path";
import { cssReadVerdict } from "@glasshome/widget-contract/widget-surface";
import type { RuleContext, RuleHit, RuleImpl } from "./engine";

const CSS_RENAMES: Readonly<Record<string, string>> = {
  "--kb-popper-anchor-width": "--popover-anchor-width",
  "data-kb-top-layer": "data-top-layer",
};

const READ_FORMS = [/var\(\s*(--[\w-]+)/g, /["'`](--[\w-]+)/g];
const DECLARED = [/(?:^|[{,;])\s*["'`]?(--[\w-]+)["'`]?\s*:/gm, /setProperty\(\s*["'`](--[\w-]+)/g];

function sourceFiles(root: string): string[] {
  try {
    return readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
      .map((path) => path.split("\\").join("/"))
      .filter(
        (path) =>
          /\.(?:css|tsx?)$/.test(path) &&
          !path.endsWith(".d.ts") &&
          !path.split("/").includes("node_modules"),
      )
      .map((path) => `src/${path}`)
      .sort();
  } catch {
    return [];
  }
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function messageFor(name: string): string {
  const target = CSS_RENAMES[name];
  if (target !== undefined) return `${name} is now ${target}.`;
  if (name.startsWith("--material-")) {
    return `${name} is not readable; use material().terms or a name READABLE_CSS lists.`;
  }
  if (name.startsWith("--chart-")) return `${name} is not readable; use a theme colour.`;
  return `${name} is not readable; use a theme colour or a name READABLE_CSS lists.`;
}

const widgetOf = (path: string) => path.split("/").slice(0, 2).join("/");

function declaredNames(texts: readonly { path: string; text: string }[]): Set<string> {
  const declared = new Set<string>();
  for (const { path, text } of texts) {
    for (const form of DECLARED) {
      for (const match of text.matchAll(form)) {
        if (match[1]) declared.add(`${widgetOf(path)}|${match[1]}`);
      }
    }
  }
  return declared;
}

/** Each unreadable name in one stylesheet, once per line, in the order the scan meets them. */
function fileHits(path: string, text: string, declared: ReadonlySet<string>): RuleHit[] {
  const hits: RuleHit[] = [];
  const seen = new Set<string>();
  const add = (name: string, index: number) => {
    const line = lineOf(text, index);
    const key = `${line}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push({ rule: "C-css-vars", file: path, line, status: "fix", message: messageFor(name) });
  };
  for (const name of Object.keys(CSS_RENAMES)) {
    const pattern = new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "g");
    for (const match of text.matchAll(pattern)) add(name, match.index);
  }
  for (const form of READ_FORMS) {
    for (const match of text.matchAll(form)) {
      const name = match[1];
      if (!name || name in CSS_RENAMES || declared.has(`${widgetOf(path)}|${name}`)) continue;
      const kind = cssReadVerdict(name).kind;
      if (kind === "read" || kind === "warn") continue;
      add(name, match.index + match[0].indexOf(name));
    }
  }
  return hits;
}

function scan(ctx: RuleContext, paths: readonly string[]): RuleHit[] {
  const texts = paths.map((path) => ({ path, text: ctx.read(path) ?? "" }));
  const declared = declaredNames(texts);
  const hits = texts.flatMap(({ path, text }) => fileHits(path, text, declared));
  return hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

export const cssVars: RuleImpl = {
  project(root, ctx) {
    return scan(ctx, sourceFiles(root));
  },
};
