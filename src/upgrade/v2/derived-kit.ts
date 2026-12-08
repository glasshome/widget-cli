import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { Node, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import {
  commandCalls,
  type CommandCall,
  hassCalls,
  type HomeRead,
  homeReads,
  sheetRows,
} from "../../build/derive-capabilities";
import type { RuleContext } from "./engine";
import { manifestObjects } from "./sdk-syntax";
import { defineWidgetObjects } from "./sdk-syntax";
import { unwrapParens } from "./widget-kit";

export interface Grant {
  domain: string;
  access: "read" | "control";
  services?: string[];
  entities?: string[];
}

export interface Authored {
  object: ObjectLiteralExpression;
  list: Node;
  elements: Node[];
  grants: Grant[];
}

export function widgetFolder(file: SourceFile, ctx: RuleContext): string | undefined {
  const rel = relative(ctx.root, file.getFilePath()).split(sep);
  return rel.length === 3 && rel[0] === "src" && /^index\.tsx?$/.test(rel[2] ?? "")
    ? rel[1]
    : undefined;
}

function stringList(node: Node | undefined): string[] | undefined {
  const list = unwrapParens(node);
  if (!list || !Node.isArrayLiteralExpression(list)) return undefined;
  const words = list
    .getElements()
    .map((el) => (Node.isStringLiteral(el) ? el.getLiteralText() : null));
  return words.every((w): w is string => w !== null) ? words : undefined;
}

export function authoredGrants(file: SourceFile): Authored | undefined {
  const [object] = manifestObjects(file);
  const prop = object?.getProperty("capabilities");
  const list = Node.isPropertyAssignment(prop) ? unwrapParens(prop.getInitializer()) : undefined;
  if (!object || !list || !Node.isArrayLiteralExpression(list)) return undefined;
  const grants: Grant[] = [];
  for (const el of list.getElements()) {
    if (!Node.isObjectLiteralExpression(el)) return undefined;
    const grant: Partial<Grant> = {};
    for (const p of el.getProperties()) {
      if (!Node.isPropertyAssignment(p)) return undefined;
      const init = p.getInitializer();
      const key = p.getName().replace(/^["']|["']$/g, "");
      if ((key === "domain" || key === "access") && init && Node.isStringLiteral(init)) {
        Object.assign(grant, { [key]: init.getLiteralText() });
      } else if (key === "services" || key === "entities") {
        const words = stringList(init);
        if (!words) return undefined;
        Object.assign(grant, { [key]: words });
      } else return undefined;
    }
    if (grant.domain === undefined || (grant.access !== "read" && grant.access !== "control")) {
      return undefined;
    }
    grants.push(grant as Grant);
  }
  return { object, list, elements: list.getElements(), grants };
}

export function settingsDomains(file: SourceFile): Record<string, { domain: string }> | undefined {
  const [define] = defineWidgetObjects(file);
  if (!define) return undefined;
  const prop = define.getProperty("settings");
  let object: Node | undefined;
  if (!prop) return {};
  if (Node.isPropertyAssignment(prop)) object = unwrapParens(prop.getInitializer());
  else if (Node.isShorthandPropertyAssignment(prop)) {
    object = file.getVariableDeclaration(prop.getName())?.getInitializer();
  }
  if (object && Node.isIdentifier(object)) {
    object = file.getVariableDeclaration(object.getText())?.getInitializer();
  }
  if (!object || !Node.isObjectLiteralExpression(object)) return undefined;
  const found: Record<string, { domain: string }> = {};
  for (const p of object.getProperties()) {
    if (!Node.isPropertyAssignment(p)) continue;
    const init = p.getInitializer();
    if (!init || !Node.isCallExpression(init)) continue;
    const callee = init.getExpression().getText();
    const [arg] = init.getArguments();
    if (/\.entit(y|ies)$/.test(callee) && arg && Node.isStringLiteral(arg)) {
      found[p.getName()] = { domain: arg.getLiteralText() };
    }
  }
  return found;
}

export interface Reads {
  calls: CommandCall[];
  reads: HomeRead["field"][];
  hass: { file: string; line: number }[];
  sheet: { domains: string[] }[];
}

/** The build's own readers over the project's current text, written to a scratch tree. */
export function readCode(file: SourceFile, ctx: RuleContext, folder: string): Reads {
  const scratch = mkdtempSync(join(tmpdir(), "glasshome-derive-"));
  try {
    for (const source of file.getProject().getSourceFiles()) {
      const path = source.getFilePath();
      const rel = relative(ctx.root, path);
      if (rel.startsWith("..") || rel.split(sep).includes("node_modules")) continue;
      if (!rel.startsWith(`src${sep}`) || source.isDeclarationFile()) continue;
      mkdirSync(dirname(join(scratch, rel)), { recursive: true });
      writeFileSync(join(scratch, rel), source.getFullText());
    }
    const dir = join(scratch, "src", folder);
    return {
      calls: commandCalls(dir),
      reads: [...new Set(homeReads(dir).map((read) => read.field))],
      hass: hassCalls(dir),
      sheet: sheetRows(dir),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const NONE = Symbol("not a literal");

export function literalOf(node: Node | undefined): unknown {
  const expr = unwrapParens(node);
  if (!expr) return NONE;
  if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.getLiteralText();
  }
  if (Node.isNumericLiteral(expr)) return expr.getLiteralValue();
  if (expr.getText() === "true") return true;
  if (expr.getText() === "false") return false;
  if (expr.getText() === "null") return null;
  if (Node.isArrayLiteralExpression(expr)) {
    const items = expr.getElements().map(literalOf);
    return items.includes(NONE) ? NONE : items;
  }
  if (Node.isObjectLiteralExpression(expr)) {
    const out: Record<string, unknown> = {};
    for (const p of expr.getProperties()) {
      if (!Node.isPropertyAssignment(p)) return NONE;
      const value = literalOf(p.getInitializer());
      if (value === NONE) return NONE;
      out[p.getName().replace(/^["']|["']$/g, "")] = value;
    }
    return out;
  }
  return NONE;
}

export const isLiteral = (value: unknown): boolean => value !== NONE;

export function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (o: object) => Object.keys(o).sort();
  const [ka, kb] = [keys(a), keys(b)];
  return (
    ka.length === kb.length &&
    ka.every(
      (key, i) =>
        key === kb[i] &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

export function defaultConfigOf(file: SourceFile): Record<string, unknown> | undefined {
  const [define] = defineWidgetObjects(file);
  const prop = define?.getProperty("settings");
  let object: Node | undefined = Node.isPropertyAssignment(prop)
    ? unwrapParens(prop.getInitializer())
    : Node.isShorthandPropertyAssignment(prop)
      ? file.getVariableDeclaration(prop.getName())?.getInitializer()
      : undefined;
  if (object && Node.isIdentifier(object)) {
    object = file.getVariableDeclaration(object.getText())?.getInitializer();
  }
  if (!prop) return {};
  if (!object || !Node.isObjectLiteralExpression(object)) return undefined;
  const config: Record<string, unknown> = {};
  for (const p of object.getProperties()) {
    if (!Node.isPropertyAssignment(p)) return undefined;
    const init = p.getInitializer();
    if (!init || !Node.isCallExpression(init)) return undefined;
    if (/\.entit(y|ies)$/.test(init.getExpression().getText())) {
      config[p.getName()] = [];
      continue;
    }
    const options = init.getArguments().find(Node.isObjectLiteralExpression);
    const fallback = options?.getProperty("default");
    const value = Node.isPropertyAssignment(fallback) ? literalOf(fallback.getInitializer()) : NONE;
    if (value === NONE) return undefined;
    config[p.getName()] = value;
  }
  return config;
}
