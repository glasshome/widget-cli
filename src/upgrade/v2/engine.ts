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
  /** A project that already holds the root's files, so a caller with many roots loads the libraries once. */
  project?: Project;
}

export function addOwnFiles(project: Project, root: string): void {
  const globs = ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"];
  project.addSourceFilesAtPaths(globs.map((glob) => join(root, glob)));
}

function openProject(root: string): Project {
  const tsConfigFilePath = join(root, "tsconfig.json");
  const project = existsSync(tsConfigFilePath)
    ? new Project({ tsConfigFilePath })
    : new Project({ compilerOptions: { allowJs: false } });
  addOwnFiles(project, root);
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

/** How many of the first and last lines two versions share. */
function commonEnds(a: readonly string[], b: readonly string[]): { head: number; tail: number } {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) {
    tail += 1;
  }
  return { head, tail };
}

/** The longest-common-subsequence table of two line lists, `width` entries per row. */
function lcsTable(midA: readonly string[], midB: readonly string[]): Uint32Array {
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
  return table;
}

/** Which old line index each surviving line of the new text is, by index. */
function matchedLines(a: readonly string[], b: readonly string[]): Map<number, number> {
  const { head, tail } = commonEnds(a, b);
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const width = midB.length + 1;
  const table = lcsTable(midA, midB);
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
  return match;
}

function lineMap(oldText: string, newText: string): (line: number) => number {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const match = matchedLines(a, b);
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

/** Moves every tracked hit of `file` to where its line went when the text changed. */
function settleHits(
  tracked: readonly Tracked[],
  file: string,
  before: string,
  after: string,
  from: number,
): void {
  if (before === after) return;
  const map = lineMap(before, after);
  tracked.forEach((entry, index) => {
    if (entry.hit.file !== file) return;
    const live = liveLine(entry.hit);
    if (live !== undefined) entry.line = live;
    else if (anchorOf(entry.hit) || index < from) entry.line = map(entry.line);
  });
}

interface RunState {
  root: string;
  project: Project;
  outside: Map<string, string | null>;
  tracked: Tracked[];
}

const relPath = (root: string, path: string) => relative(root, path).split(sep).join("/");

function makeContext(
  state: RunState,
  widgets: readonly string[],
  pins: Readonly<Record<string, string>>,
): RuleContext {
  const { root, project, outside, tracked } = state;
  const ctx: RuleContext = {
    root,
    widgets,
    manifestIcon: (widget) =>
      manifestIcon(root, widget) ?? inlineIcon(ctx.read(`src/${widget}/index.tsx`)),
    manifestName: (widget) =>
      manifestName(root, widget) ?? inlineName(ctx.read(`src/${widget}/index.tsx`)),
    pins,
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
        settleHits(tracked, relPath(root, loaded.getFilePath()), before, text, tracked.length);
      }
    },
  };
  return ctx;
}

function runStep(state: RunState, ctx: RuleContext, files: readonly SourceFile[], impl: RuleImpl) {
  const { root, tracked } = state;
  for (const file of files) {
    if (file.wasForgotten()) continue;
    const before = file.getFullText();
    const from = tracked.length;
    const found = impl.source?.(file, ctx) ?? [];
    tracked.push(...found.map((hit) => ({ hit, line: hit.line })));
    if (!file.wasForgotten()) {
      settleHits(tracked, relPath(root, file.getFilePath()), before, file.getFullText(), from);
    }
  }
  const found = impl.project?.(root, ctx) ?? [];
  tracked.push(...found.map((hit) => ({ hit, line: hit.line })));
}

function changedFiles(
  state: RunState,
  files: readonly SourceFile[],
  original: ReadonlyMap<string, string>,
): Record<string, string | null> {
  const written: Record<string, string | null> = {};
  for (const [path, text] of state.outside) {
    if (text !== diskText(state.root, path)) written[path] = text;
  }
  for (const file of files) {
    if (file.wasForgotten()) continue;
    if (file.getFullText() !== original.get(file.getFilePath())) {
      written[relPath(state.root, file.getFilePath())] = file.getFullText();
    }
  }
  return written;
}

function persist(root: string, written: Readonly<Record<string, string | null>>): void {
  for (const [path, text] of Object.entries(written)) {
    const abs = join(root, path);
    if (text === null) rmSync(abs, { force: true });
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    }
  }
}

export async function applyRules(
  root: string,
  steps: readonly RuleStep[],
  options: RulesOptions = {},
): Promise<RulesRun> {
  const project = options.project ?? openProject(root);
  const files = sourceFiles(project, root);
  const original = new Map(files.map((file) => [file.getFilePath(), file.getFullText()]));
  const widgets = discoverWidgets(root);
  const state: RunState = { root, project, outside: new Map(), tracked: [] };
  const ctx = makeContext(state, widgets, options.pins ?? SCAFFOLD_PINS);

  for (const { id, impl } of steps) {
    if (!options.only || options.only.includes(id)) runStep(state, ctx, files, impl);
  }

  const written = changedFiles(state, files, original);
  if (!options.dry) persist(root, written);

  const changed = Object.keys(written).length;
  return {
    edits: changed,
    files: changed,
    scanned: files.length,
    widgets: widgets.length,
    written,
    hits: state.tracked.map(({ hit, line }) => ({ ...hit, line: liveLine(hit) ?? line })),
  };
}

export function runRules(root: string, options: RulesOptions = {}): Promise<RulesRun> {
  return applyRules(
    root,
    UPGRADE_RULES.map(({ id }) => ({ id, impl: RULE_IMPLS[id] as RuleImpl })),
    options,
  );
}
