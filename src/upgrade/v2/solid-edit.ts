import { relative, sep } from "node:path";
import { Node, type SourceFile } from "ts-morph";
import type { JsxElement, JsxSelfClosingElement } from "ts-morph";
import type { RuleId } from "../rules";
import type { RuleContext, RuleHit } from "./engine";
import { addNamed, localNames, pruneImport } from "./solid-kit";

export interface Edit {
  start: number;
  end: number;
  text: string;
  status?: RuleHit["status"];
  message?: string;
}

export interface Held {
  start: number;
  status: "check" | "fix";
  message?: string;
}

export interface Plan {
  edits: Edit[];
  held: Held[];
}

class ImportPlan {
  private readonly adds: { name: string; home: string; type: boolean }[] = [];
  private readonly prunes: { modules: readonly string[]; name: string }[] = [];

  constructor(private readonly file: SourceFile) {}

  local(name: string, modules: readonly string[], home: string, type = false): string | undefined {
    const have = localNames(this.file, modules, name)[0];
    if (have) return have;
    if (this.adds.some((add) => add.name === name)) return name;
    if (this.file.getLocal(name)) return undefined;
    this.adds.push({ name, home, type });
    return name;
  }

  prune(modules: readonly string[], name: string): void {
    this.prunes.push({ modules, name });
  }

  apply(): void {
    for (const { name, home, type } of this.adds) addNamed(this.file, home, name, { type });
    for (const { modules, name } of this.prunes) pruneImport(this.file, modules, name);
  }
}

interface Site {
  pos: number;
  status: RuleHit["status"];
  message?: string;
}

function outermost(edits: readonly Edit[]): Edit[] {
  const sorted = [...edits].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Edit[] = [];
  for (const edit of sorted) {
    const last = kept.at(-1);
    if (last && edit.start < last.end) continue;
    kept.push(edit);
  }
  return kept;
}

function applyEdits(text: string, edits: readonly Edit[]): string {
  let out = "";
  let at = 0;
  for (const edit of edits) {
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

function mapThrough(pos: number, edits: readonly Edit[]): number {
  let delta = 0;
  for (const edit of edits) {
    if (pos < edit.start) break;
    if (pos < edit.end) return edit.start + delta;
    delta += edit.text.length - (edit.end - edit.start);
  }
  return pos + delta;
}

const MAX_PASSES = 8;

function lineAt(text: string, pos: number): number {
  let line = 1;
  for (let i = 0; i < pos && i < text.length; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

export function rewriteFile(
  ctx: RuleContext,
  file: SourceFile,
  rule: RuleId,
  collect: (file: SourceFile, imports: ImportPlan) => Plan,
): RuleHit[] {
  let sites: Site[] = [];
  let held: Held[] = [];
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const imports = new ImportPlan(file);
    const plan = collect(file, imports);
    const edits = outermost(plan.edits);
    held = plan.held;
    if (!edits.length) break;
    const before = file.getFullText();
    const edited = applyEdits(before, edits);
    sites = sites.map((site) => ({ ...site, pos: mapThrough(site.pos, edits) }));
    for (const edit of edits) {
      if (edit.status) {
        sites.push({
          pos: mapThrough(edit.start, edits),
          status: edit.status,
          ...(edit.message === undefined ? {} : { message: edit.message }),
        });
      }
    }
    file.replaceWithText(edited);
    imports.apply();
    const shift = file.getFullText().length - edited.length;
    sites = sites.map((site) => ({ ...site, pos: site.pos + shift }));
  }
  const text = file.getFullText();
  const path = relative(ctx.root, file.getFilePath()).split(sep).join("/");
  return [...sites, ...held.map((h) => ({ pos: h.start, status: h.status, message: h.message }))]
    .sort((a, b) => a.pos - b.pos)
    .map((site) => ({
      rule,
      file: path,
      line: lineAt(text, site.pos),
      status: site.status,
      ...(site.message === undefined ? {} : { message: site.message }),
    }));
}

export function renameTags(
  element: JsxElement | JsxSelfClosingElement,
  text: string,
  status?: RuleHit["status"],
  message?: string,
): Edit[] {
  const names = Node.isJsxElement(element)
    ? [element.getOpeningElement().getTagNameNode(), element.getClosingElement().getTagNameNode()]
    : [element.getTagNameNode()];
  return names.map((name, index) => ({
    start: name.getStart(),
    end: name.getEnd(),
    text,
    ...(index === 0 && status ? { status } : {}),
    ...(index === 0 && message !== undefined ? { message } : {}),
  }));
}
