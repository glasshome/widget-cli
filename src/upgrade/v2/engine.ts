import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import { SCAFFOLD_PINS } from "../../scaffold/render";
import { discoverWidgets } from "../../utils/manifest";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { anchorOf } from "./ast";
import { RULE_IMPLS } from "./index";

export interface RuleHit {
  rule: RuleId;
  file: string;
  line: number;
  status: "done" | "check" | "fix";
  message?: string;
  fix?: string;
}

export interface RuleContext {
  root: string;
  widgets: readonly string[];
  manifestIcon(widget: string): string | undefined;
  manifestName(widget: string): string | undefined;
  pins: Readonly<Record<string, string>>;
  read(path: string): string | null;
  write(path: string, text: string | null): void;
}

export interface RuleImpl {
  source?(file: SourceFile, ctx: RuleContext): RuleHit[];
  project?(root: string, ctx: RuleContext): RuleHit[];
}

export interface RulesRun {
  edits: number;
  files: number;
  scanned: number;
  widgets: number;
  written: Record<string, string | null>;
  hits: RuleHit[];
}

export interface RulesOptions {
  only?: readonly RuleId[];
  dry?: boolean;
  pins?: Readonly<Record<string, string>>;
}

function openProject(root: string): Project {
  const tsConfigFilePath = join(root, "tsconfig.json");
  const project = existsSync(tsConfigFilePath)
    ? new Project({ tsConfigFilePath })
    : new Project({ compilerOptions: { allowJs: false } });
  const globs = ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"];
  project.addSourceFilesAtPaths(globs.map((glob) => join(root, glob)));
  return project;
}

function sourceFiles(project: Project, root: string): SourceFile[] {
  const own = join(root, sep);
  return project
    .getSourceFiles()
    .filter(
      (file) =>
        file.getFilePath().startsWith(own) &&
        !file.getFilePath().includes(`${sep}node_modules${sep}`) &&
        !file.isDeclarationFile(),
    )
    .sort((a, b) => a.getFilePath().localeCompare(b.getFilePath()));
}

function manifestIcon(root: string, widget: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "src", widget, "manifest.json"), "utf8"));
    return typeof manifest.icon === "string" ? manifest.icon : undefined;
  } catch {
    return undefined;
  }
}

function manifestName(root: string, widget: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(root, "src", widget, "manifest.json"), "utf8"));
    return typeof manifest.name === "string" ? manifest.name : undefined;
  } catch {
    return undefined;
  }
}

function inlineName(source: string | null): string | undefined {
  return source === null
    ? undefined
    : /manifest:\s*\{[^}]*?\bname:\s*["'`]([^"'`]+)["'`]/s.exec(source)?.[1];
}

function inlineIcon(source: string | null): string | undefined {
  return source === null ? undefined : /\bicon:\s*["'`]([^"'`]+)["'`]/.exec(source)?.[1];
}

function lineMap(oldText: string, newText: string): (line: number) => number {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) {
    tail += 1;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const width = midB.length + 1;
  const table = new Uint32Array((midA.length + 1) * width);
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        midA[i] === midB[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const match = new Map<number, number>();
  for (let i = 0; i < head; i += 1) match.set(i, i);
  for (let k = 0; k < tail; k += 1) match.set(a.length - 1 - k, b.length - 1 - k);
  for (let i = 0, j = 0; i < midA.length && j < midB.length;) {
    if (midA[i] === midB[j]) {
      match.set(head + i, head + j);
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) i += 1;
    else j += 1;
  }
  const nextMatch = (index: number): number => {
    for (let next = index + 1; next < a.length; next += 1) {
      const hit = match.get(next);
      if (hit !== undefined) return hit;
    }
    return b.length;
  };
  return (line) => {
    const index = line - 1;
    for (let back = 0; back <= index; back += 1) {
      const hit = match.get(index - back);
      if (hit === undefined) continue;
      const room = nextMatch(index) - hit - 1;
      return Math.min(hit + Math.min(back, Math.max(room, 0)), b.length - 1) + 1;
    }
    return line;
  };
}

function liveLine(hit: RuleHit): number | undefined {
  const node = anchorOf(hit);
  return node && !node.wasForgotten() ? node.getStartLineNumber() : undefined;
}

interface Tracked {
  hit: RuleHit;
  line: number;
}

function diskText(root: string, path: string): string | null {
  const abs = join(root, path);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

export interface RuleStep {
  id: RuleId;
  impl: RuleImpl;
}

export async function applyRules(
  root: string,
  steps: readonly RuleStep[],
  options: RulesOptions = {},
): Promise<RulesRun> {
  const project = openProject(root);
  const files = sourceFiles(project, root);
  const rel = (path: string) => relative(root, path).split(sep).join("/");
  const original = new Map(files.map((file) => [file.getFilePath(), file.getFullText()]));
  const outside = new Map<string, string | null>();
  const widgets = discoverWidgets(root);
  const tracked: Tracked[] = [];

  const settle = (file: string, before: string, after: string, from: number) => {
    if (before === after) return;
    const map = lineMap(before, after);
    tracked.forEach((entry, index) => {
      if (entry.hit.file !== file) return;
      const live = liveLine(entry.hit);
      if (live !== undefined) entry.line = live;
      else if (anchorOf(entry.hit) || index < from) entry.line = map(entry.line);
    });
  };

  const ctx: RuleContext = {
    root,
    widgets,
    manifestIcon: (widget) =>
      manifestIcon(root, widget) ?? inlineIcon(ctx.read(`src/${widget}/index.tsx`)),
    manifestName: (widget) =>
      manifestName(root, widget) ?? inlineName(ctx.read(`src/${widget}/index.tsx`)),
    pins: options.pins ?? SCAFFOLD_PINS,
    read(path) {
      if (outside.has(path)) return outside.get(path) ?? null;
      const loaded = project.getSourceFile(join(root, path));
      return loaded && !loaded.wasForgotten() ? loaded.getFullText() : diskText(root, path);
    },
    write(path, text) {
      const loaded = project.getSourceFile(join(root, path));
      if (!loaded) {
        outside.set(path, text);
        return;
      }
      const before = loaded.getFullText();
      if (text === null) {
        loaded.forget();
        outside.set(path, null);
      } else if (text !== before) {
        loaded.replaceWithText(text);
        settle(rel(loaded.getFilePath()), before, text, tracked.length);
      }
    },
  };

  const ids = options.only;
  for (const { id, impl } of steps) {
    if (ids && !ids.includes(id)) continue;
    for (const file of files) {
      if (file.wasForgotten()) continue;
      const before = file.getFullText();
      const from = tracked.length;
      const found = impl.source?.(file, ctx) ?? [];
      tracked.push(...found.map((hit) => ({ hit, line: hit.line })));
      if (!file.wasForgotten()) settle(rel(file.getFilePath()), before, file.getFullText(), from);
    }
    const found = impl.project?.(root, ctx) ?? [];
    tracked.push(...found.map((hit) => ({ hit, line: hit.line })));
  }

  const written: Record<string, string | null> = {};
  for (const [path, text] of outside) {
    if (text !== diskText(root, path)) written[path] = text;
  }
  for (const file of files) {
    if (file.wasForgotten()) continue;
    if (file.getFullText() !== original.get(file.getFilePath())) {
      written[rel(file.getFilePath())] = file.getFullText();
    }
  }
  if (!options.dry) {
    for (const [path, text] of Object.entries(written)) {
      const abs = join(root, path);
      if (text === null) rmSync(abs, { force: true });
      else {
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, text);
      }
    }
  }

  const changed = Object.keys(written).length;
  return {
    edits: changed,
    files: changed,
    scanned: files.length,
    widgets: widgets.length,
    written,
    hits: tracked.map(({ hit, line }) => ({
      ...hit,
      line: liveLine(hit) ?? line,
    })),
  };
}

export function runRules(root: string, options: RulesOptions = {}): Promise<RulesRun> {
  return applyRules(
    root,
    UPGRADE_RULES.map(({ id }) => ({ id, impl: RULE_IMPLS[id] as RuleImpl })),
    options,
  );
}
