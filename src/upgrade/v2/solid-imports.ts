import {
  type Block,
  type CallExpression,
  type ImportDeclaration,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { type Held, type Plan, rewriteFile } from "./solid-edit";
import {
  addNamed,
  CORE,
  asOperand,
  callsOf,
  enclosingFunction,
  type FunctionNode,
  indentOf,
  findSpecifier,
  flushHits,
  isFunctionNode,
  localNames,
  OLD_WEB,
  type Pending,
  ruleWhy,
  STORE,
  served,
  WEB,
} from "./solid-kit";

function namesFrom(file: SourceFile, from: string): string[] {
  return file
    .getImportDeclarations()
    .filter((d) => d.getModuleSpecifierValue() === from)
    .flatMap((d) => d.getNamedImports().map((n) => n.getName()));
}

interface Moved {
  name: string;
  to: string;
}

const optionalAlias = (alias: string | undefined) => (alias === undefined ? {} : { alias });

/** Retargets a declaration whose names all move to one module, unless that module is already imported the same way. */
function retarget(
  file: SourceFile,
  decl: ImportDeclaration,
  first: string | undefined,
): string | undefined {
  if (first === undefined) return undefined;
  const declType = decl.isTypeOnly();
  const taken = file
    .getImportDeclarations()
    .some(
      (d) =>
        d !== decl &&
        d.getModuleSpecifierValue() === first &&
        !d.getNamespaceImport() &&
        d.isTypeOnly() === declType,
    );
  if (taken) return undefined;
  decl.setModuleSpecifier(first);
  return first;
}

function moveDeclaration(
  file: SourceFile,
  decl: ImportDeclaration,
  destOf: (name: string) => string | undefined,
): Moved[] {
  const plan = decl.getNamedImports().map((spec) => ({ spec, to: destOf(spec.getName()) }));
  const movable = plan.filter((p) => p.to !== undefined);
  if (!movable.length) return [];
  const stuck = movable.length < plan.length || decl.getDefaultImport() !== undefined;
  const declType = decl.isTypeOnly();
  const retargeted = stuck ? undefined : retarget(file, decl, movable[0]?.to);
  const moved: Moved[] = [];
  for (const { spec, to } of movable) {
    if (to === undefined) continue;
    moved.push({ name: spec.getName(), to });
    if (to === retargeted) continue;
    addNamed(file, to, spec.getName(), {
      ...optionalAlias(spec.getAliasNode()?.getText()),
      type: declType || spec.isTypeOnly(),
    });
    spec.remove();
  }
  if (!decl.wasForgotten() && !decl.getNamedImports().length && !decl.getDefaultImport()) {
    decl.remove();
  }
  return moved;
}

export function moveNames(
  file: SourceFile,
  from: string,
  destOf: (name: string) => string | undefined,
): Moved[] {
  const moved: Moved[] = [];
  for (const decl of file.getImportDeclarations()) {
    if (decl.getModuleSpecifierValue() !== from || decl.getNamespaceImport()) continue;
    moved.push(...moveDeclaration(file, decl, destOf));
  }
  return moved;
}

export function doneAt(file: SourceFile, moved: readonly Moved[]): Pending[] {
  return moved.flatMap(({ name, to }) => {
    const node = findSpecifier(file, to, name);
    return node ? [{ node, status: "done" as const }] : [];
  });
}

const webDestination = (name: string): string | undefined =>
  served(WEB, name) ? WEB : served(CORE, name) ? CORE : undefined;

export const importsWeb: RuleImpl = {
  source(file, ctx) {
    const moved = moveNames(file, OLD_WEB, webDestination);
    const pending: Pending[] = [];
    for (const { name, to } of moved) {
      const node = findSpecifier(file, to, name);
      if (!node) continue;
      const portal = name === "Portal" && to === WEB;
      pending.push(
        portal
          ? { node, status: "check", message: ruleWhy("S2-imports-web") }
          : { node, status: "done" },
      );
    }
    for (const name of namesFrom(file, OLD_WEB)) {
      const node = findSpecifier(file, OLD_WEB, name);
      if (node) pending.push({ node, status: "fix", message: "Not served to widgets." });
    }
    return flushHits(ctx, file, "S2-imports-web", pending);
  },
};

export const importsStore: RuleImpl = {
  source(file, ctx) {
    const moved = moveNames(file, STORE, (name) => (served(CORE, name) ? CORE : undefined));
    return flushHits(ctx, file, "S2-imports-store", doneAt(file, moved));
  },
};

export const jsxType: RuleImpl = {
  source(file, ctx) {
    const moved = moveNames(file, CORE, (name) => (name === "JSX" ? WEB : undefined));
    return flushHits(ctx, file, "S2-jsx-type", doneAt(file, moved));
  },
};

const unwrapFix = "snapshot is already a name here. Replace unwrap(x) with snapshot(x) by hand.";

export const storeUnwrap: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-store-unwrap", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [STORE, CORE], "unwrap"))) {
        const callee = call.getExpression();
        const local = imports.local("snapshot", [CORE], CORE);
        if (local === undefined) {
          plan.held.push({ start: call.getStart(), status: "fix", message: unwrapFix });
          continue;
        }
        plan.edits.push({
          start: callee.getStart(),
          end: callee.getEnd(),
          text: local,
          status: "done",
        });
      }
      if (plan.edits.length) imports.prune([STORE, CORE], "unwrap");
      return plan;
    });
  },
};

function ownReturnsValue(fn: Node): boolean {
  return fn
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .some((ret) => ret.getExpression() !== undefined && enclosingFunction(ret) === fn);
}

function plainDraft(arg: Node | undefined): arg is FunctionNode {
  if (!isFunctionNode(arg)) return false;
  return !arg.isAsync() && arg.getParameters().length <= 1 && !ownReturnsValue(arg);
}

function blockedBody(fn: FunctionNode): string {
  const body = fn.getBody();
  if (!Node.isArrowFunction(fn) || Node.isBlock(body)) return fn.getText();
  const head = fn.getSourceFile().getFullText().slice(fn.getStart(), body.getStart());
  return `${head}{ ${body.getText()}; }`;
}

export const storeProduce: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-store-produce", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [STORE, CORE], "produce"))) {
        const parent = call.getParent();
        const arg = call.getArguments()[0];
        const direct =
          Node.isCallExpression(parent) &&
          parent.getExpression() !== call &&
          parent.getArguments().length === 1 &&
          call.getArguments().length === 1 &&
          plainDraft(arg);
        if (direct && isFunctionNode(arg)) {
          plan.edits.push({
            start: call.getStart(),
            end: call.getEnd(),
            text: blockedBody(arg),
            status: "done",
          });
        } else {
          plan.held.push({
            start: call.getStart(),
            status: "fix",
            message: ruleWhy("S2-store-produce"),
          });
        }
      }
      if (plan.edits.length) imports.prune([STORE, CORE], "produce");
      return plan;
    });
  },
};

export const storeRaw: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-store-raw", () => {
      const held: Held[] = [];
      const raws = localNames(file, [STORE, CORE], "$RAW");
      for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (
          !raws.includes(id.getText()) ||
          id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)
        ) {
          continue;
        }
        const parent = id.getParent();
        const access = Node.isElementAccessExpression(parent) ? parent : undefined;
        held.push({
          start: (access ?? id).getStart(),
          status: "fix",
          message: `$RAW is gone in Solid 2. Use snapshot(${access?.getExpression().getText() ?? "store"}) from solid-js.`,
        });
      }
      for (const call of callsOf(file, localNames(file, [STORE, CORE], "createMutable"))) {
        held.push({
          start: call.getStart(),
          status: "fix",
          message: "createMutable is gone. Use createStore.",
        });
      }
      return { edits: [], held };
    });
  },
};

type Callback = { value: Node } | { block: Block };

function callbackOf(call: CallExpression): Callback | undefined {
  const [fn, ...rest] = call.getArguments();
  if (rest.length || !isFunctionNode(fn) || fn.isAsync() || fn.getParameters().length) {
    return undefined;
  }
  const body = fn.getBody();
  return Node.isBlock(body) ? { block: body } : { value: body };
}

const DECLARING = new Set([
  SyntaxKind.VariableStatement,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
]);

function dedentedLines(block: Block): string[] {
  const lines = block.getText().slice(1, -1).split("\n");
  if (lines.length === 1) return [(lines[0] ?? "").trim()];
  while (lines.length && (lines[0] ?? "").trim() === "") lines.shift();
  while (lines.length && (lines.at(-1) ?? "").trim() === "") lines.pop();
  const indents = lines
    .slice(1)
    .filter((l) => l.trim())
    .map((l) => /^\s*/.exec(l)?.[0].length ?? 0);
  const drop = indents.length ? Math.min(...indents) : 0;
  return lines.map((l, i) => (i === 0 ? l.trim() : l.slice(drop)));
}

const SAFE_VALUE_PARENTS = new Set([
  SyntaxKind.VariableDeclaration,
  SyntaxKind.ReturnStatement,
  SyntaxKind.PropertyAssignment,
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.ArrayLiteralExpression,
  SyntaxKind.JsxExpression,
]);

function valueText(call: Node, value: Node): string {
  const parent = call.getParent();
  const comma = Node.isBinaryExpression(value) && value.getOperatorToken().getText() === ",";
  const safe =
    parent !== undefined &&
    !comma &&
    (SAFE_VALUE_PARENTS.has(parent.getKind()) ||
      (Node.isCallExpression(parent) && parent.getExpression() !== call));
  return safe ? value.getText() : asOperand(value);
}

function inlineStatement(statement: Node, block: Block): string | undefined {
  const statements = block.getStatements();
  if (!statements.length || ownReturnsValueOrBare(block)) return undefined;
  const host = statement.getParent();
  const loose =
    Node.isBlock(host) ||
    Node.isSourceFile(host) ||
    Node.isCaseClause(host) ||
    Node.isDefaultClause(host);
  const lines = dedentedLines(block);
  const indent = indentOf(statement);
  if (statements.some((s) => DECLARING.has(s.getKind())) || !loose) {
    const body = lines.map((l) => (l ? `${indent}  ${l}` : l)).join("\n");
    return `{\n${body}\n${indent}}`;
  }
  return lines.map((l, i) => (i === 0 || !l ? l : `${indent}${l}`)).join("\n");
}

function ownReturnsValueOrBare(block: Block): boolean {
  const fn = block.getParent();
  return block
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .some((ret) => enclosingFunction(ret) === fn);
}

function batchText(call: CallExpression): { start: number; end: number; text: string } | undefined {
  const parts = callbackOf(call);
  if (!parts) return undefined;
  const parent = call.getParent();
  const statement = Node.isExpressionStatement(parent) ? parent : undefined;
  const range = (node: Node, text: string) => ({
    start: node.getStart(),
    end: node.getEnd(),
    text,
  });
  if ("value" in parts) {
    if (!statement) return range(call, valueText(call, parts.value));
    const blocked =
      Node.isObjectLiteralExpression(parts.value) ||
      Node.isFunctionExpression(parts.value) ||
      Node.isClassExpression(parts.value);
    return blocked ? undefined : range(statement, `${parts.value.getText()};`);
  }
  if (statement) {
    const text = inlineStatement(statement, parts.block);
    return text === undefined ? undefined : range(statement, text);
  }
  const [only, ...more] = parts.block.getStatements();
  if (more.length || !only || !Node.isReturnStatement(only) || !only.getExpression()) {
    return undefined;
  }
  return range(call, valueText(call, only.getExpressionOrThrow()));
}

const HELD = "Inline the batch callback by hand.";

export const batchRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-batch", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [CORE], "batch"))) {
        const edit = batchText(call);
        if (edit) plan.edits.push({ ...edit, status: "done" });
        else plan.held.push({ start: call.getStart(), status: "fix", message: HELD });
      }
      if (plan.edits.length) imports.prune([CORE], "batch");
      return plan;
    });
  },
};
