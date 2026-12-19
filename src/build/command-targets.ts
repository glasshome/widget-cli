import {
  type CallExpression,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  ts,
} from "ts-morph";

const SDK = "@glasshome/widget-sdk";
export const isSdkModule = (specifier: string | undefined) =>
  specifier === SDK || specifier === `${SDK}/hass`;

const DEPTH = 16;
const NARROWING = new Set([
  "filter",
  "find",
  "findLast",
  "slice",
  "at",
  "sort",
  "toSorted",
  "reverse",
  "toReversed",
]);
const EITHER = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken]);

export const unwrap = (node: Node | undefined): Node | undefined => {
  let at = node;
  while (
    at &&
    (Node.isParenthesizedExpression(at) ||
      Node.isAsExpression(at) ||
      Node.isNonNullExpression(at) ||
      Node.isSatisfiesExpression(at))
  ) {
    at = at.getExpression();
  }
  return at;
};

const declarationsOf = (node: Node): Node[] => {
  const symbol = node.getSymbol();
  return (symbol?.getAliasedSymbol() ?? symbol)?.getDeclarations() ?? [];
};

const ownDeclarations = (node: Node): Node[] => node.getSymbol()?.getDeclarations() ?? [];

function isSdkName(callee: Node, names: readonly string[]): boolean {
  if (Node.isIdentifier(callee)) {
    return ownDeclarations(callee).some(
      (decl) =>
        Node.isImportSpecifier(decl) &&
        isSdkModule(decl.getImportDeclaration().getModuleSpecifierValue()) &&
        names.includes(decl.getName()),
    );
  }
  if (Node.isPropertyAccessExpression(callee) && names.includes(callee.getName())) {
    return ownDeclarations(callee.getExpression()).some(
      (decl) =>
        Node.isNamespaceImport(decl) &&
        decl.getFirstAncestorByKind(ts.SyntaxKind.ImportDeclaration)?.getModuleSpecifierValue() ===
          SDK,
    );
  }
  return false;
}

export const isSdkCall = (
  node: Node | undefined,
  names: readonly string[],
): node is CallExpression =>
  node !== undefined && Node.isCallExpression(node) && isSdkName(node.getExpression(), names);

export const boundInitializer = (identifier: Node): Node | undefined => {
  for (const decl of declarationsOf(identifier)) {
    if (Node.isVariableDeclaration(decl)) return unwrap(decl.getInitializer());
  }
  return undefined;
};

function firstParameterOf(identifier: Node): Node | undefined {
  const decl = ownDeclarations(identifier).find((decl) => Node.isParameterDeclaration(decl));
  const owner = decl?.getParent();
  return decl && owner && Node.isParametered(owner) && owner.getParameters()[0] === decl
    ? owner
    : undefined;
}

/** `X` for `p.config.X` where `p` is a function's first parameter. */
function configKey(expression: Node | undefined): string | null {
  const node = unwrap(expression);
  if (!node || !Node.isPropertyAccessExpression(node)) return null;
  const config = node.getExpression();
  if (!Node.isPropertyAccessExpression(config) || config.getName() !== "config") return null;
  const owner = config.getExpression();
  return Node.isIdentifier(owner) && firstParameterOf(owner) ? node.getName() : null;
}

function isSheetCallback(owner: Node): boolean {
  let parent = owner.getParent();
  while (
    parent &&
    (Node.isConditionalExpression(parent) ||
      Node.isParenthesizedExpression(parent) ||
      Node.isBinaryExpression(parent))
  ) {
    parent = parent.getParent();
  }
  if (Node.isPropertyAssignment(parent)) return parent.getName() === "sheet";
  const attr = Node.isJsxExpression(parent) ? parent.getParent() : undefined;
  return Node.isJsxAttribute(attr) && attr.getNameNode().getText() === "sheet";
}

/** Where a command's target comes from: settings fields, the sheet's scope, or somewhere the build cannot see. */
export interface Reach {
  fields: Set<string>;
  scope: boolean;
  unseen: boolean;
}

const reach = (): Reach => ({ fields: new Set(), scope: false, unseen: false });

function join(into: Reach, from: Reach): Reach {
  for (const field of from.fields) into.fields.add(field);
  into.scope ||= from.scope;
  into.unseen ||= from.unseen;
  return into;
}

const unseen = (): Reach => ({ ...reach(), unseen: true });

function ownReturns(fn: Node): Node[] {
  const body =
    Node.isFunctionDeclaration(fn) || Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)
      ? fn.getBody()
      : undefined;
  if (!body) return [];
  if (!Node.isBlock(body)) return [body];
  return body
    .getDescendantsOfKind(ts.SyntaxKind.ReturnStatement)
    .filter((ret) => ret.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a)) === fn)
    .flatMap((ret) => ret.getExpression() ?? []);
}

/** The function a name stands for: a declaration, or a variable holding an arrow or function expression. */
function functionNamed(identifier: Node): Node | undefined {
  for (const decl of declarationsOf(identifier)) {
    if (Node.isFunctionDeclaration(decl)) return decl;
    if (Node.isVariableDeclaration(decl)) {
      const init = unwrap(decl.getInitializer());
      if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) return init;
    }
  }
  return undefined;
}

type Use = CallExpression | JsxOpeningElement | JsxSelfClosingElement;

/** Each call of the function `fn` and each JSX tag that renders it, within the files `inside` admits. */
function usesOf(fn: Node, inside: (node: Node) => boolean): Use[] {
  const name = Node.isFunctionDeclaration(fn)
    ? fn.getNameNode()
    : fn.getParentIfKind(ts.SyntaxKind.VariableDeclaration)?.getNameNode();
  if (!name || !Node.isIdentifier(name)) return [];
  return name.findReferencesAsNodes().flatMap((ref): Use[] => {
    if (!inside(ref)) return [];
    const parent = ref.getParent();
    if (Node.isCallExpression(parent) && parent.getExpression() === ref) return [parent];
    if (
      (Node.isJsxOpeningElement(parent) || Node.isJsxSelfClosingElement(parent)) &&
      parent.getTagNameNode() === ref
    ) {
      return [parent];
    }
    return [];
  });
}

/** A literal that names no entity: a string, an empty list, undefined. */
const isNothing = (at: Node): boolean =>
  Node.isStringLiteral(at) ||
  Node.isNoSubstitutionTemplateLiteral(at) ||
  (Node.isArrayLiteralExpression(at) && at.getElements().length === 0) ||
  at.getText() === "undefined";

/** The parts an expression's value may come from: the list of `list[i]`, either side of `??`, the right of a `&&` guard, both branches. */
function valueParts(at: Node): Node[] | undefined {
  if (Node.isElementAccessExpression(at)) return [at.getExpression()];
  if (Node.isConditionalExpression(at)) return [at.getWhenTrue(), at.getWhenFalse()];
  if (!Node.isBinaryExpression(at)) return undefined;
  const op = at.getOperatorToken().getKind();
  if (EITHER.has(op)) return [at.getLeft(), at.getRight()];
  return op === ts.SyntaxKind.AmpersandAmpersandToken ? [at.getRight()] : undefined;
}

// The control-flow components whose child callback receives an item of one attribute.
const FLOW_ITEM: Readonly<Record<string, string>> = { Show: "when", For: "each", Index: "each" };

/** The attribute a `<Show>` or `<For>` hands its child callback, when `fn` is that callback. */
function flowSource(fn: Node): Node | undefined {
  const holder = fn.getParent();
  const element = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  if (!element || !Node.isJsxElement(element)) return undefined;
  const opening = element.getOpeningElement();
  const key = FLOW_ITEM[opening.getTagNameNode().getText()];
  const attr = key ? opening.getAttribute(key) : undefined;
  const init = attr && Node.isJsxAttribute(attr) ? attr.getInitializer() : undefined;
  return init && Node.isJsxExpression(init) ? init.getExpression() : undefined;
}

class Tracer {
  private readonly seen = new Set<Node>();
  private depth = 0;

  constructor(private readonly inside: (node: Node) => boolean) {}

  of(node: Node | undefined): Reach {
    const at = unwrap(node);
    if (!at || this.depth > DEPTH) return unseen();
    if (this.seen.has(at)) return reach();
    this.seen.add(at);
    this.depth += 1;
    try {
      return this.step(at);
    } finally {
      this.depth -= 1;
    }
  }

  private step(at: Node): Reach {
    const key = configKey(at);
    if (key) return { ...reach(), fields: new Set([key]) };
    if (isNothing(at)) return reach();
    if (Node.isArrowFunction(at) || Node.isFunctionExpression(at)) {
      return at.getParameters().length > 0 ? unseen() : this.all(ownReturns(at));
    }
    if (Node.isCallExpression(at)) return this.call(at);
    if (Node.isPropertyAccessExpression(at)) return this.prop(at);
    if (Node.isIdentifier(at)) return this.name(at);
    const parts = valueParts(at);
    return parts ? this.all(parts) : unseen();
  }

  private all(nodes: readonly (Node | undefined)[]): Reach {
    return nodes.reduce((sum, node) => join(sum, this.of(node)), reach());
  }

  private call(at: CallExpression): Reach {
    const callee = unwrap(at.getExpression());
    const [first] = at.getArguments();
    if (!callee) return unseen();
    if (isSdkName(callee, ["useEntity", "useEntities"])) return this.of(first);
    if (Node.isIdentifier(callee) && callee.getText() === "createMemo") return this.of(first);
    if (Node.isPropertyAccessExpression(callee) && NARROWING.has(callee.getName())) {
      return this.of(callee.getExpression());
    }
    if (at.getArguments().length === 0) return this.of(callee);
    const fn = Node.isIdentifier(callee) ? functionNamed(callee) : undefined;
    return fn ? this.all(ownReturns(fn)) : unseen();
  }

  /** `props.X` of a component: what each tag that renders it passes as `X`. */
  private prop(at: Node): Reach {
    if (!Node.isPropertyAccessExpression(at)) return unseen();
    const owner = at.getExpression();
    if (at.getName() === "id") return this.of(owner);
    const fn = Node.isIdentifier(owner) ? firstParameterOf(owner) : undefined;
    if (!fn) return unseen();
    const key = at.getName();
    const passed = usesOf(fn, this.inside).flatMap((use) => {
      if (Node.isCallExpression(use)) return [];
      const attr = use
        .getAttributes()
        .find((a) => Node.isJsxAttribute(a) && a.getNameNode().getText() === key);
      return attr && Node.isJsxAttribute(attr) ? [attr.getInitializer()] : [undefined];
    });
    if (!passed.length) return unseen();
    return this.all(
      passed.map((init) => (init && Node.isJsxExpression(init) ? init.getExpression() : init)),
    );
  }

  private name(at: Node): Reach {
    const bound = boundInitializer(at);
    if (bound) return this.of(bound);
    const param = ownDeclarations(at).find((decl) => Node.isParameterDeclaration(decl));
    const owner = param?.getParent();
    if (!param || !owner || !Node.isParametered(owner)) return unseen();
    const index = owner.getParameters().indexOf(param as never);
    if (index === 0 && isSheetCallback(owner)) return { ...reach(), scope: true };
    const flow = index === 0 ? flowSource(owner) : undefined;
    if (flow) return this.of(flow);
    const calls = usesOf(owner, this.inside).flatMap((use) =>
      Node.isCallExpression(use) ? [use] : [],
    );
    if (!calls.length) return unseen();
    return this.all(calls.map((call) => call.getArguments()[index]));
  }
}

/** The settings fields, or the sheet's scope, a command's target reaches. */
export const reachOf = (target: Node | undefined, inside: (node: Node) => boolean): Reach =>
  new Tracer(inside).of(target);
