import {
  type CallExpression,
  type ElementAccessExpression,
  type Identifier,
  Node,
  type PropertyAccessExpression,
  SyntaxKind,
  type VariableDeclaration,
  VariableDeclarationKind,
} from "ts-morph";
import { localReferences } from "./ast";

const MAX_HOPS = 3;
const ITERATORS = new Set(["map", "flatMap", "forEach", "find", "filter", "some", "every"]);
const PASS_THROUGH = new Set<SyntaxKind>([
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.NonNullExpression,
  SyntaxKind.AsExpression,
  SyntaxKind.SatisfiesExpression,
]);

export const isTCall = (call: Node): boolean => {
  if (!Node.isCallExpression(call)) return false;
  const callee = call.getExpression();
  return (
    callee.getText() === "t" ||
    (Node.isPropertyAccessExpression(callee) && callee.getName() === "t")
  );
};

function isMembershipTest(ref: Node): boolean {
  const parent = ref.getParent();
  if (Node.isBinaryExpression(parent)) {
    return (
      parent.getOperatorToken().getKind() === SyntaxKind.InKeyword && parent.getRight() === ref
    );
  }
  return (
    Node.isCallExpression(parent) &&
    parent.getExpression().getText() === "Object.hasOwn" &&
    parent.getArguments()[0] === ref
  );
}

function calleeParameter(call: CallExpression, index: number): Identifier | undefined {
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee)) return undefined;
  const symbol = callee.getSymbol();
  const target = symbol?.getAliasedSymbol() ?? symbol;
  for (const decl of target?.getDeclarations() ?? []) {
    if (decl.getSourceFile().isDeclarationFile()) return undefined;
    const fn = Node.isVariableDeclaration(decl) ? decl.getInitializer() : decl;
    if (
      Node.isFunctionDeclaration(fn) ||
      Node.isArrowFunction(fn) ||
      Node.isFunctionExpression(fn)
    ) {
      const name = fn.getParameters()[index]?.getNameNode();
      return Node.isIdentifier(name) ? name : undefined;
    }
  }
  return undefined;
}

function iteratorParameter(call: CallExpression, access: Node): Identifier | undefined {
  if (!Node.isPropertyAccessExpression(access) || !ITERATORS.has(access.getName())) {
    return undefined;
  }
  const [callback] = call.getArguments();
  if (!Node.isArrowFunction(callback) && !Node.isFunctionExpression(callback)) return undefined;
  const name = callback.getParameters()[0]?.getNameNode();
  return Node.isIdentifier(name) ? name : undefined;
}

/** The wider expression a value stays part of as it moves toward a t() call, when `parent` only wraps it. */
function widening(parent: Node, cur: Node): Node | undefined {
  if (PASS_THROUGH.has(parent.getKind())) return parent;
  if (
    Node.isBinaryExpression(parent) &&
    ["??", "||"].includes(parent.getOperatorToken().getText())
  ) {
    return parent;
  }
  return Node.isConditionalExpression(parent) && parent.getCondition() !== cur ? parent : undefined;
}

/** Whether a member read of `cur` ends in a t() key: an iterator callback's item must, any other read widens. */
function memberFlow(
  parent: PropertyAccessExpression | ElementAccessExpression,
  hops: number,
): boolean | Node {
  const call = parent.getParent();
  if (Node.isCallExpression(call) && call.getExpression() === parent) {
    const item = iteratorParameter(call, parent);
    return item !== undefined && readsOnlyKeys(item, hops + 1);
  }
  return parent;
}

/** Whether a call or declaration that takes the value ends in a t() key. */
function takenBy(parent: Node, cur: Node, hops: number): boolean {
  if (Node.isCallExpression(parent)) {
    if (isTCall(parent)) return parent.getArguments()[0] === cur;
    const index = parent.getArguments().indexOf(cur);
    const param = index < 0 ? undefined : calleeParameter(parent, index);
    return param !== undefined && readsOnlyKeys(param, hops + 1);
  }
  if (Node.isVariableDeclaration(parent) && parent.getInitializer() === cur) {
    const name = parent.getNameNode();
    return Node.isIdentifier(name) && readsOnlyKeys(name, hops + 1);
  }
  return false;
}

/** The value at `start`, or a slice of it, ends as the key of a t() call on every path. */
function flowsToT(start: Node, hops: number): boolean {
  let cur = start;
  for (let parent = cur.getParent(); parent; parent = cur.getParent()) {
    const wider = widening(parent, cur);
    if (wider) {
      cur = wider;
      continue;
    }
    if (
      (Node.isElementAccessExpression(parent) || Node.isPropertyAccessExpression(parent)) &&
      parent.getExpression() === cur
    ) {
      const next = memberFlow(parent, hops);
      if (typeof next === "boolean") return next;
      cur = next;
      continue;
    }
    return takenBy(parent, cur, hops);
  }
  return false;
}

function readsOnlyKeys(name: Identifier, hops: number): boolean {
  if (hops > MAX_HOPS) return false;
  const refs = localReferences(name).filter((ref) => ref !== name);
  return refs.length > 0 && refs.every((ref) => isMembershipTest(ref) || flowsToT(ref, hops));
}

function constTable(parent: Node, cur: Node, lit: Node): VariableDeclaration | undefined {
  if (!Node.isVariableDeclaration(parent) || parent.getInitializer() !== cur) return undefined;
  if (cur === lit) return undefined;
  const statement = parent.getVariableStatement();
  if (statement?.getDeclarationKind() !== VariableDeclarationKind.Const) return undefined;
  if (statement.isExported()) return undefined;
  return Node.isIdentifier(parent.getNameNode()) ? parent : undefined;
}

/** The const table a string literal is a value of, at any depth of object and array literals. */
export function keyTableOf(lit: Node): VariableDeclaration | undefined {
  let cur: Node = lit;
  for (let parent = cur.getParent(); parent; parent = cur.getParent()) {
    if (Node.isPropertyAssignment(parent) && parent.getInitializer() !== cur) return undefined;
    if (
      Node.isPropertyAssignment(parent) ||
      Node.isArrayLiteralExpression(parent) ||
      Node.isObjectLiteralExpression(parent) ||
      PASS_THROUGH.has(parent.getKind())
    ) {
      cur = parent;
      continue;
    }
    return constTable(parent, cur, lit);
  }
  return undefined;
}

const proven = new WeakMap<VariableDeclaration, boolean>();

/** Every read of the table goes to t(), so its key strings rename with the catalog. */
export function onlyTReadsOf(table: VariableDeclaration): boolean {
  const known = proven.get(table);
  if (known !== undefined) return known;
  const name = table.getNameNode();
  const ok = Node.isIdentifier(name) && readsOnlyKeys(name, 0);
  proven.set(table, ok);
  return ok;
}

function isMessageUse(ref: Node): boolean {
  const span = ref.getParent();
  const template = Node.isTemplateSpan(span) ? span.getParent() : undefined;
  const holder = template?.getParent();
  return (
    Node.isTemplateExpression(template) &&
    Node.isNewExpression(holder) &&
    holder.getExpression().getText() === "Error"
  );
}

function readsCatalogFile(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee)) return false;
  const symbol = callee.getSymbol();
  const target = symbol?.getAliasedSymbol() ?? symbol;
  return (target?.getDeclarations() ?? []).some(
    (decl) =>
      !decl.getSourceFile().isDeclarationFile() &&
      decl
        .getDescendantsOfKind(SyntaxKind.StringLiteral)
        .some((lit) => lit.getLiteralText() === "locales"),
  );
}

function isCatalogObject(node: Node, hops: number): boolean {
  if (hops > MAX_HOPS) return false;
  if (
    Node.isParenthesizedExpression(node) ||
    Node.isNonNullExpression(node) ||
    Node.isAsExpression(node)
  ) {
    return isCatalogObject(node.getExpression(), hops);
  }
  if (Node.isElementAccessExpression(node) || Node.isPropertyAccessExpression(node)) {
    return isCatalogObject(node.getExpression(), hops);
  }
  if (Node.isCallExpression(node)) return readsCatalogFile(node);
  if (Node.isIdentifier(node)) {
    return node
      .getDefinitionNodes()
      .some(
        (def) =>
          Node.isVariableDeclaration(def) &&
          def.getInitializer() !== undefined &&
          isCatalogObject(def.getInitializer() as Node, hops + 1),
      );
  }
  return false;
}

function indexesCatalog(name: Identifier, hops: number): boolean {
  if (hops > MAX_HOPS) return false;
  const refs = localReferences(name).filter((ref) => ref !== name);
  return (
    refs.length > 0 &&
    refs.every((ref) => {
      const parent = ref.getParent();
      if (Node.isElementAccessExpression(parent) && parent.getArgumentExpression() === ref) {
        return isCatalogObject(parent.getExpression(), 0);
      }
      if (isMessageUse(ref)) return true;
      if (Node.isCallExpression(parent)) {
        const index = parent.getArguments().indexOf(ref);
        const param = index < 0 ? undefined : calleeParameter(parent, index);
        return param !== undefined && indexesCatalog(param, hops + 1);
      }
      return false;
    })
  );
}

/** The literal is an argument whose parameter only ever indexes a catalog read from the widget's locales folder. */
export function isCatalogLookupArg(lit: Node): boolean {
  const call = lit.getParent();
  if (!Node.isCallExpression(call) || isTCall(call)) return false;
  const index = call.getArguments().indexOf(lit);
  const param = index < 0 ? undefined : calleeParameter(call, index);
  return param !== undefined && indexesCatalog(param, 0);
}
