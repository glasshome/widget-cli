import {
  type CallExpression,
  type Identifier,
  type ImportSpecifier,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleId } from "../rules";
import type { RuleContext, RuleHit, RuleImpl } from "./engine";
import {
  boundToImport,
  type Hoist,
  Hoister,
  importedCalls,
  isReference,
  localsOf,
  scopeFunction,
  SDK,
} from "./sdk-kit";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";

export function importedReads(
  file: SourceFile,
  modules: readonly string[],
  name: string,
): Identifier[] {
  const locals = localsOf(file, modules, name);
  if (!locals.length) return [];
  return file
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter(
      (id) =>
        locals.includes(id.getText()) &&
        !id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) &&
        isReference(id) &&
        boundToImport(id),
    );
}

export function removeProperty(
  object: ObjectLiteralExpression,
  property: Node,
): { start: number; end: number } {
  const props = object.getProperties();
  const at = props.indexOf(property as never);
  const next = props[at + 1];
  if (next) return { start: property.getStart(), end: next.getStart() };
  const prev = props[at - 1];
  if (prev) return { start: prev.getEnd(), end: property.getEnd() };
  return { start: property.getStart(), end: property.getEnd() };
}

export function defineWidgetObjects(file: SourceFile): ObjectLiteralExpression[] {
  return importedCalls(file, [SDK], "defineWidget").flatMap((call) => {
    const arg = call.getArguments()[0];
    return arg && Node.isObjectLiteralExpression(arg) ? [arg] : [];
  });
}

export function propertyNamed(object: ObjectLiteralExpression, name: string): Node | undefined {
  return object
    .getProperties()
    .find(
      (p) =>
        (Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p)) &&
        p.getName().replace(/^["']|["']$/g, "") === name,
    );
}

export function manifestObjects(file: SourceFile): ObjectLiteralExpression[] {
  return defineWidgetObjects(file).flatMap((object) => {
    const prop = propertyNamed(object, "manifest");
    if (!prop) return [];
    const value = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
    if (value && Node.isObjectLiteralExpression(value)) return [value];
    const name = Node.isShorthandPropertyAssignment(prop)
      ? prop.getName()
      : value && Node.isIdentifier(value)
        ? value.getText()
        : undefined;
    const decl = name ? file.getVariableDeclaration(name)?.getInitializer() : undefined;
    return decl && Node.isObjectLiteralExpression(decl) ? [decl] : [];
  });
}

function renameSpecifier(
  file: SourceFile,
  spec: ImportSpecifier,
  move: { from: string; to: string },
  plan: Plan,
): void {
  const alias = spec.getAliasNode();
  const taken = file.getLocal(move.to);
  const merged = spec
    .getImportDeclaration()
    .getNamedImports()
    .some((other) => other !== spec && other.getName() === move.to && !other.getAliasNode());
  if (!alias && taken && taken !== file.getLocal(move.from) && !merged) {
    plan.held.push({
      start: spec.getStart(),
      status: "fix",
      message: `${move.to} is already a name here. Rename ${move.from} by hand.`,
    });
    return;
  }
  const nameNode = spec.getNameNode();
  if (merged && !alias) {
    const { start, end } = removeSpecifier(spec);
    plan.edits.push({ start, end, text: "", status: "done" });
  } else {
    plan.edits.push({
      start: nameNode.getStart(),
      end: nameNode.getEnd(),
      text: move.to,
      status: "done",
    });
  }
  if (alias) return;
  for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getText() !== move.from || id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)) {
      continue;
    }
    if (!isReference(id)) continue;
    plan.edits.push({ start: id.getStart(), end: id.getEnd(), text: move.to });
  }
}

export function renameImported(
  ctx: RuleContext,
  file: SourceFile,
  rule: RuleId,
  move: { from: string; to: string; modules: readonly string[] },
): RuleHit[] {
  return rewriteFile(ctx, file, rule, () => {
    const plan: Plan = { edits: [], held: [] };
    const specs = file
      .getImportDeclarations()
      .filter((d) => move.modules.includes(d.getModuleSpecifierValue()))
      .flatMap((d) => d.getNamedImports())
      .filter((spec) => spec.getName() === move.from);
    for (const spec of specs) renameSpecifier(file, spec, move, plan);
    return plan;
  });
}

function needsParens(node: Node): boolean {
  const parent = node.getParent();
  if (!parent) return false;
  if (Node.isVariableDeclaration(parent) || Node.isPropertyAssignment(parent)) return false;
  if (Node.isParenthesizedExpression(parent) || Node.isReturnStatement(parent)) return false;
  if (Node.isJsxExpression(parent) || Node.isExpressionStatement(parent)) return false;
  if (Node.isCallExpression(parent) && parent.getExpression() !== node) return false;
  if (Node.isArrowFunction(parent) && parent.getBody() === node) return false;
  if (Node.isTemplateSpan(parent) || Node.isArrayLiteralExpression(parent)) return false;
  if (Node.isConditionalExpression(parent)) return parent.getCondition() !== node;
  if (Node.isBinaryExpression(parent)) {
    return ![
      SyntaxKind.AmpersandAmpersandToken,
      SyntaxKind.BarBarToken,
      SyntaxKind.QuestionQuestionToken,
      SyntaxKind.EqualsToken,
    ].includes(parent.getOperatorToken().getKind());
  }
  return true;
}

export const wrapped = (node: Node, text: string): string =>
  needsParens(node) ? `(${text})` : text;

export function lineRange(node: Node): { start: number; end: number } {
  const text = node.getSourceFile().getFullText();
  const start = node.getStart();
  const end = node.getEnd();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", end);
  const before = text.slice(lineStart, start);
  const after = lineEnd === -1 ? text.slice(end) : text.slice(end, lineEnd);
  if (/^[ \t]*$/.test(before) && /^[ \t]*$/.test(after)) {
    return { start: lineStart, end: lineEnd === -1 ? text.length : lineEnd + 1 };
  }
  return { start, end };
}

export function removeSpecifier(spec: ImportSpecifier): { start: number; end: number } {
  const decl = spec.getImportDeclaration();
  const specs = decl.getNamedImports();
  if (specs.length === 1 && !decl.getDefaultImport() && !decl.getNamespaceImport()) {
    return lineRange(decl);
  }
  const at = specs.indexOf(spec);
  const next = specs[at + 1];
  if (next) return { start: spec.getStart(), end: next.getStart() };
  const prev = specs[at - 1];
  return prev
    ? { start: prev.getEnd(), end: spec.getEnd() }
    : { start: spec.getStart(), end: spec.getEnd() };
}

interface CallSpec {
  rule: RuleId;
  hook: string;
  modules?: readonly string[];
  door?: Hoist;
  accept?(call: CallExpression): boolean;
  /** A call the rule cannot rewrite and lists as `fix` with the rule's why, every run. */
  hold?(call: CallExpression): boolean;
  text?(call: CallExpression, bound: string): string;
  callee?(bound: string): string;
  rename?: string;
  held?: boolean;
}

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

/** The edit for one call of a retired hook, or undefined when it stays (held calls land in `plan`). */
function callEdit(
  spec: CallSpec,
  call: CallExpression,
  hoister: Hoister,
  imports: PlanImports,
  plan: Plan,
): Edit | undefined {
  const node = call.getExpression();
  const bound = spec.door ? hoister.bind(call, spec.door) : undefined;
  const renamed = spec.rename ? imports.local(spec.rename, [SDK], SDK) : undefined;
  if (spec.door && bound === undefined) {
    if (spec.held && !scopeFunction(call)) {
      plan.held.push({ start: call.getStart(), status: "fix", message: ruleWhy(spec.rule) });
    }
    return undefined;
  }
  if (spec.rename && renamed === undefined) return undefined;
  const swap = { status: "done" as const };
  if (spec.text && bound !== undefined) {
    return {
      start: call.getStart(),
      end: call.getEnd(),
      text: spec.text(call, bound),
      ...swap,
    };
  }
  if (spec.callee && bound !== undefined) {
    return { start: node.getStart(), end: node.getEnd(), text: spec.callee(bound), ...swap };
  }
  return renamed === undefined
    ? undefined
    : { start: node.getStart(), end: node.getEnd(), text: renamed, ...swap };
}

export function callRule(spec: CallSpec): RuleImpl {
  const modules = spec.modules ?? [SDK];
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, spec.rule, (_file, imports) => {
        const plan: Plan = { edits: [], held: [] };
        const hoister = new Hoister(file, imports);
        for (const call of importedCalls(file, modules, spec.hook)) {
          if (spec.hold?.(call)) {
            plan.held.push({ start: call.getStart(), status: "fix", message: ruleWhy(spec.rule) });
            continue;
          }
          if (spec.accept && !spec.accept(call)) continue;
          const edit = callEdit(spec, call, hoister, imports, plan);
          if (edit) plan.edits.push(edit);
        }
        plan.edits.push(...hoister.edits());
        if (plan.edits.length) imports.prune(modules, spec.hook);
        return plan;
      });
    },
  };
}
