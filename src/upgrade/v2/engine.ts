import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Project, type SourceFile } from "ts-morph";
import { SCAFFOLD_PINS } from "../../scaffold/render";
import { discoverWidgets } from "../../utils/manifest";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { currentLine } from "./ast";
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
  pins: Readonly<Record<string, string>>;
  write(path: string, text: string | null): void;
}

export interface RuleImpl {
  source?(file: SourceFile, ctx: RuleContext): RuleHit[];
  project?(root: string, ctx: RuleContext): RuleHit[];
}

export interface RulesRun {
  edits: number;
  files: number;
  widgets: number;
  written: Record<string, string | null>;
  hits: RuleHit[];
}

export interface RulesOptions {
  only?: readonly RuleId[];
  dry?: boolean;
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

export async function runRules(root: string, options: RulesOptions = {}): Promise<RulesRun> {
  const project = openProject(root);
  const files = sourceFiles(project, root);
  const original = new Map(files.map((file) => [file.getFilePath(), file.getFullText()]));
  const outside = new Map<string, string | null>();
  const widgets = discoverWidgets(root);
  let edits = 0;

  const ctx: RuleContext = {
    root,
    widgets,
    manifestIcon: (widget) => manifestIcon(root, widget),
    pins: SCAFFOLD_PINS,
    write(path, text) {
      edits += 1;
      const abs = join(root, path);
      const loaded = project.getSourceFile(abs);
      if (!loaded) outside.set(path, text);
      else if (text === null) {
        loaded.forget();
        outside.set(path, null);
      } else loaded.replaceWithText(text);
    },
  };

  const hits: RuleHit[] = [];
  const ids = options.only;
  for (const rule of UPGRADE_RULES) {
    if (ids && !ids.includes(rule.id)) continue;
    const impl: RuleImpl = RULE_IMPLS[rule.id];
    for (const file of files) {
      if (file.wasForgotten()) continue;
      const before = file.getFullText();
      hits.push(...(impl.source?.(file, ctx) ?? []));
      if (!file.wasForgotten() && file.getFullText() !== before) edits += 1;
    }
    hits.push(...(impl.project?.(root, ctx) ?? []));
  }

  const written: Record<string, string | null> = Object.fromEntries(outside);
  for (const file of files) {
    if (file.wasForgotten()) continue;
    if (file.getFullText() !== original.get(file.getFilePath())) {
      written[relative(root, file.getFilePath()).split(sep).join("/")] = file.getFullText();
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

  return {
    edits,
    files: Object.keys(written).length,
    widgets: widgets.length,
    written,
    hits: hits.map((hit) => ({ ...hit, line: currentLine(hit) })),
  };
}
