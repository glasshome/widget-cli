import { WIDGET_SURFACE_V2 } from "@glasshome/widget-contract/widget-surface";
import {
  type ArrowFunction,
  type CallExpression,
  type FunctionExpression,
  type ImportDeclaration,
  type JsxElement,
  type JsxSelfClosingElement,
  type ImportSpecifier,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { importedAs, siteHit } from "./ast";
import type { RuleContext, RuleHit } from "./engine";

export const CORE = "solid-js";
export const STORE = "solid-js/store";
export const WEB = "@solidjs/web";
export const OLD_WEB = "solid-js/web";

export type FunctionNode = ArrowFunction | FunctionExpression;

export const isFunctionNode = (node: Node | undefined): node is FunctionNode =>
  node !== undefined && (Node.isArrowFunction(node) || Node.isFunctionExpression(node));

export function served(module: string, name: string): boolean {
  const names = WIDGET_SURFACE_V2.modules[module];
  return Array.isArray(names) && names.includes(name);
}

export function ruleWhy(id: RuleId): string {
  return UPGRADE_RULES.find((rule) => rule.id === id)?.why ?? "";
}

export function localNames(file: SourceFile, modules: readonly string[], name: string): string[] {
  return modules.flatMap((module) => importedAs(file, module, name));
}

export function callsOf(file: SourceFile, locals: readonly string[]): CallExpression[] {
  if (!locals.length) return [];
  return file.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const callee = call.getExpression();
    return Node.isIdentifier(callee) && locals.includes(callee.getText());
  });
}

export function addNamed(
  file: SourceFile,
  module: string,
  name: string,
  options: { alias?: string; type?: boolean } = {},
): void {
  const { alias, type = false } = options;
  const decls = file
    .getImportDeclarations()
    .filter((d) => d.getModuleSpecifierValue() === module && !d.getNamespaceImport());
  const present = decls.some((d) =>
    d.getNamedImports().some((n) => n.getName() === name && n.getAliasNode()?.getText() === alias),
  );
  if (present) return;
  const target = type
    ? (decls.find((d) => d.isTypeOnly()) ?? decls[0])
    : decls.find((d) => !d.isTypeOnly());
  if (target) {
    target.addNamedImport({
      name,
      ...(alias === undefined ? {} : { alias }),
      isTypeOnly: type && !target.isTypeOnly(),
    });
    return;
  }
  const last = file.getImportDeclarations().at(-1);
  file.insertImportDeclaration(last ? file.getStatements().indexOf(last) + 1 : 0, {
    moduleSpecifier: module,
    namedImports: [{ name, ...(alias === undefined ? {} : { alias }) }],
    isTypeOnly: type,
  });
}

function referencedElsewhere(file: SourceFile, local: string): boolean {
  return file.getDescendantsOfKind(SyntaxKind.Identifier).some((id) => {
    if (id.getText() !== local || id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)) {
      return false;
    }
    const parent = id.getParent();
    return !(Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id);
  });
}

function pruneSpecifiers(file: SourceFile, decl: ImportDeclaration, name: string): void {
  for (const spec of decl.getNamedImports()) {
    if (spec.getName() !== name) continue;
    if (referencedElsewhere(file, spec.getAliasNode()?.getText() ?? name)) continue;
    spec.remove();
  }
}

const emptyImport = (decl: ImportDeclaration): boolean =>
  !decl.wasForgotten() &&
  !decl.getNamedImports().length &&
  !decl.getDefaultImport() &&
  !decl.getNamespaceImport();

export function pruneImport(file: SourceFile, modules: readonly string[], name: string): void {
  for (const module of modules) {
    for (const decl of file.getImportDeclarations()) {
      if (decl.getModuleSpecifierValue() !== module) continue;
      pruneSpecifiers(file, decl, name);
      if (emptyImport(decl)) decl.remove();
    }
  }
}

export function findSpecifier(
  file: SourceFile,
  module: string,
  name: string,
): ImportSpecifier | undefined {
  return file
    .getImportDeclarations()
    .filter((d) => d.getModuleSpecifierValue() === module)
    .flatMap((d) => d.getNamedImports())
    .find((spec) => spec.getName() === name);
}

export interface Pending {
  node: Node;
  status: RuleHit["status"];
  message?: string;
}

export function flushHits(
  ctx: RuleContext,
  file: SourceFile,
  rule: RuleId,
  pending: readonly Pending[],
): RuleHit[] {
  return pending
    .filter((entry) => !entry.node.wasForgotten())
    .sort((a, b) => a.node.getStart() - b.node.getStart())
    .map((entry) => siteHit(ctx, file, rule, entry.node, entry.status, entry.message));
}

const PRIMARY = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.CallExpression,
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.NumericLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.TemplateExpression,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.ObjectLiteralExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.PrefixUnaryExpression,
  SyntaxKind.AwaitExpression,
]);

export function asOperand(expr: Node): string {
  return PRIMARY.has(expr.getKind()) ? expr.getText() : `(${expr.getText()})`;
}

export function enclosingFunction(node: Node): Node | undefined {
  return node.getFirstAncestor(
    (a) =>
      Node.isArrowFunction(a) ||
      Node.isFunctionExpression(a) ||
      Node.isFunctionDeclaration(a) ||
      Node.isMethodDeclaration(a),
  );
}

export function indentOf(node: Node): string {
  const text = node.getSourceFile().getFullText();
  const start = node.getStart();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, start))?.[0] ?? "";
}

export function hasComment(node: Node): boolean {
  return /\/\/|\/\*/.test(node.getText());
}

export function jsxElementsOf(
  file: SourceFile,
  locals: readonly string[],
): (JsxElement | JsxSelfClosingElement)[] {
  if (!locals.length) return [];
  const named = (el: JsxElement | JsxSelfClosingElement) =>
    locals.includes(
      (Node.isJsxElement(el) ? el.getOpeningElement() : el).getTagNameNode().getText(),
    );
  return [
    ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].filter(named);
}

const LOOSE_OPERATOR = /^(?:,|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])?=)$/;

export function asCondition(expr: Node): string {
  const loose =
    Node.isConditionalExpression(expr) ||
    Node.isArrowFunction(expr) ||
    Node.isYieldExpression(expr) ||
    (Node.isBinaryExpression(expr) && LOOSE_OPERATOR.test(expr.getOperatorToken().getText()));
  return loose ? `(${expr.getText()})` : expr.getText();
}

function functionName(fn: Node): string | undefined {
  if (Node.isFunctionDeclaration(fn) || Node.isFunctionExpression(fn)) {
    const own = fn.getName();
    if (own) return own;
  }
  const parent = fn.getParent();
  if (Node.isVariableDeclaration(parent)) return parent.getName();
  return undefined;
}

export function isComponentFunction(fn: Node | undefined): boolean {
  if (!fn) return false;
  const name = functionName(fn);
  if (!name || !/^[A-Z]/.test(name)) return false;
  return (
    fn.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
    fn.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length > 0 ||
    fn.getDescendantsOfKind(SyntaxKind.JsxFragment).length > 0
  );
}
