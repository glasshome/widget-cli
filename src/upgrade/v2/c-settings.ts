import {
  type CallExpression,
  type Expression,
  type FunctionDeclaration,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { SDK, importedCalls, localsOf } from "./sdk-kit";
import {
  defineWidgetObjects,
  importedReads,
  manifestObjects,
  propertyNamed,
  removeProperty,
  renameImported,
} from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { flushHits, type Pending, ruleWhy } from "./solid-kit";

const REFINERS = new Set(["refine", "superRefine", "check"]);

function rootOf(expr: Node): string | undefined {
  let cur: Node = expr;
  for (;;) {
    if (Node.isCallExpression(cur) || Node.isPropertyAccessExpression(cur))
      cur = cur.getExpression();
    else if (Node.isParenthesizedExpression(cur) || Node.isNonNullExpression(cur)) {
      cur = cur.getExpression();
    } else break;
  }
  return Node.isIdentifier(cur) ? cur.getText() : undefined;
}

function isShapeLiteral(
  object: ObjectLiteralExpression,
  roots: ReadonlySet<string>,
  names: ReadonlySet<string>,
) {
  const props = object.getProperties();
  if (!props.length) return false;
  return props.every((prop) => {
    if (Node.isPropertyAssignment(prop)) {
      const init = prop.getInitializer();
      const root = init ? rootOf(init) : undefined;
      return root !== undefined && roots.has(root);
    }
    if (Node.isSpreadAssignment(prop)) {
      const target = prop.getExpression();
      return Node.isIdentifier(target) && names.has(target.getText());
    }
    return false;
  });
}

function isDefineConfigCall(file: SourceFile, node: Node | undefined): node is CallExpression {
  return (
    node !== undefined &&
    Node.isCallExpression(node) &&
    importedCalls(file, [SDK], "defineConfig").includes(node)
  );
}

function isExtendCall(node: Node | undefined): node is CallExpression {
  if (!node || !Node.isCallExpression(node)) return false;
  const callee = node.getExpression();
  return Node.isPropertyAccessExpression(callee) && callee.getName() === "extend";
}

function shapeNames(file: SourceFile): Set<string> {
  const roots = new Set([...localsOf(file, [SDK], "field"), ...localsOf(file, [SDK], "z")]);
  const names = new Set<string>();
  const decls = file
    .getVariableDeclarations()
    .filter((d) => Node.isIdentifier(d.getNameNode()) && d.getInitializer() !== undefined);
  for (let grew = true; grew;) {
    grew = false;
    for (const decl of decls) {
      if (names.has(decl.getName())) continue;
      const init = decl.getInitializer();
      const shaped =
        isDefineConfigCall(file, init) ||
        (isExtendCall(init) && receiverIsShape(file, init, names)) ||
        (init !== undefined &&
          Node.isObjectLiteralExpression(init) &&
          isShapeLiteral(init, roots, names));
      if (shaped) {
        names.add(decl.getName());
        grew = true;
      }
    }
  }
  return names;
}

function receiverIsShape(
  file: SourceFile,
  call: CallExpression,
  names: ReadonlySet<string>,
): boolean {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const receiver = callee.getExpression();
  if (Node.isIdentifier(receiver)) return names.has(receiver.getText());
  return (
    isDefineConfigCall(file, receiver) ||
    (isExtendCall(receiver) && receiverIsShape(file, receiver, names))
  );
}

function parts(file: SourceFile, expr: Node): string[] | undefined {
  if (Node.isIdentifier(expr)) return [`...${expr.getText()}`];
  if (isDefineConfigCall(file, expr)) {
    const arg = expr.getArguments()[0];
    if (expr.getArguments().length !== 1 || !arg || !Node.isObjectLiteralExpression(arg))
      return undefined;
    return bodyOf(arg);
  }
  if (isExtendCall(expr)) {
    const callee = expr.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) return undefined;
    const base = parts(file, callee.getExpression());
    const arg = expr.getArguments()[0];
    if (!base || !arg || expr.getArguments().length !== 1) return undefined;
    if (Node.isObjectLiteralExpression(arg)) return [...base, ...bodyOf(arg)];
    return [...base, `...${arg.getText()}`];
  }
  return undefined;
}

function bodyOf(object: ObjectLiteralExpression): string[] {
  const inner = object.getText().slice(1, -1).trim().replace(/,\s*$/, "");
  return inner ? [inner] : [];
}

const foldText = (items: readonly string[]): string =>
  `{ ${items.join(", ")} }`.replace("{  }", "{}");

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

function foldExtends(file: SourceFile, names: ReadonlySet<string>, plan: Plan): void {
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!isExtendCall(call)) continue;
    const items = receiverIsShape(file, call, names) ? parts(file, call) : undefined;
    if (!items) continue;
    const parent = call.getParent();
    if (isExtendCall(parent) && parent.getExpression().getFirstChild() === call) continue;
    plan.edits.push({
      start: call.getStart(),
      end: call.getEnd(),
      text: foldText(items),
      status: "done",
    });
  }
}

function foldDefineConfig(file: SourceFile, plan: Plan, why: string): void {
  for (const call of importedCalls(file, [SDK], "defineConfig")) {
    const parent = call.getParent();
    if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === call) {
      if (parent.getName() !== "extend" && !REFINERS.has(parent.getName())) {
        plan.held.push({ start: parent.getStart(), status: "fix", message: why });
      }
      continue;
    }
    const arg = call.getArguments()[0];
    if (call.getArguments().length === 1 && arg && Node.isObjectLiteralExpression(arg)) {
      plan.edits.push({
        start: call.getStart(),
        end: call.getEnd(),
        text: arg.getText(),
        status: "done",
      });
    } else {
      plan.held.push({ start: call.getStart(), status: "fix", message: why });
    }
  }
}

function renameConfigSchema(file: SourceFile, plan: Plan): void {
  for (const object of defineWidgetObjects(file)) {
    const prop = propertyNamed(object, "configSchema");
    if (!prop) continue;
    if (Node.isShorthandPropertyAssignment(prop)) {
      plan.edits.push({
        start: prop.getStart(),
        end: prop.getEnd(),
        text: "settings: configSchema",
        status: "done",
      });
    } else if (Node.isPropertyAssignment(prop)) {
      const key = prop.getNameNode();
      plan.edits.push({
        start: key.getStart(),
        end: key.getEnd(),
        text: "settings",
        status: "done",
      });
    }
  }
}

export const configFold: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-config-fold", (_file, imports: PlanImports) => {
      const plan: Plan = { edits: [], held: [] };
      const names = shapeNames(file);
      const why = ruleWhy("C-config-fold");
      foldExtends(file, names, plan);
      foldDefineConfig(file, plan, why);
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const receiver = access.getExpression();
        const member = access.getName();
        if (member === "extend" || REFINERS.has(member)) continue;
        if (Node.isIdentifier(receiver) && names.has(receiver.getText())) {
          plan.held.push({ start: access.getStart(), status: "fix", message: why });
        }
      }
      renameConfigSchema(file, plan);
      if (plan.edits.length) imports.prune([SDK], "defineConfig");
      return plan;
    });
  },
};

export const configCheck: RuleImpl = {
  source(file, ctx) {
    const names = shapeNames(file);
    const pending: Pending[] = [];
    for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      if (!REFINERS.has(access.getName())) continue;
      const receiver = access.getExpression();
      const shaped =
        (Node.isIdentifier(receiver) && names.has(receiver.getText())) ||
        isDefineConfigCall(file, receiver) ||
        (isExtendCall(receiver) && receiverIsShape(file, receiver, names));
      if (!shaped) continue;
      const call = access.getParent();
      pending.push({
        node: Node.isCallExpression(call) ? call : access,
        status: "fix",
        message: ruleWhy("C-config-check"),
      });
    }
    return flushHits(ctx, file, "C-config-check", pending);
  },
};

const isStringArray = (text: string | undefined) => text === "string[]" || text === "Array<string>";

function idFields(file: SourceFile): Set<string> {
  const entities = new Set<string>();
  const fields = new Set(localsOf(file, [SDK], "field"));
  for (const prop of file.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    const init = prop.getInitializer();
    if (!init || !Node.isCallExpression(init)) continue;
    const callee = init.getExpression();
    if (
      Node.isPropertyAccessExpression(callee) &&
      callee.getName() === "entities" &&
      Node.isIdentifier(callee.getExpression()) &&
      fields.has(callee.getExpression().getText())
    ) {
      entities.add(prop.getName());
    }
  }
  return entities;
}

function readsIds(node: Node | undefined, ids: ReadonlySet<string>): boolean {
  return node !== undefined && Node.isPropertyAccessExpression(node) && ids.has(node.getName());
}

function callablesOf(file: SourceFile): Map<string, FunctionDeclaration | Expression> {
  const callables = new Map<string, FunctionDeclaration | Expression>();
  for (const fn of file.getFunctions()) {
    const name = fn.getName();
    if (name) callables.set(name, fn);
  }
  for (const decl of file.getVariableDeclarations()) {
    const init = decl.getInitializer();
    if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
      callables.set(decl.getName(), init);
    }
  }
  return callables;
}

function idParameters(
  call: CallExpression,
  target: FunctionDeclaration | Expression | undefined,
  ids: ReadonlySet<string>,
): Node[] {
  if (
    !target ||
    !(
      Node.isFunctionDeclaration(target) ||
      Node.isArrowFunction(target) ||
      Node.isFunctionExpression(target)
    )
  ) {
    return [];
  }
  return call.getArguments().flatMap((arg, index) => {
    const param = target.getParameters()[index];
    return param && isStringArray(param.getTypeNode()?.getText()) && readsIds(arg, ids)
      ? [param]
      : [];
  });
}

export const readonlyIds: RuleImpl = {
  source(file, ctx) {
    const ids = idFields(file);
    if (!ids.size) return [];
    const pending: Pending[] = [];
    const message = ruleWhy("C-readonly-ids");
    for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
      if (isStringArray(decl.getTypeNode()?.getText()) && readsIds(decl.getInitializer(), ids)) {
        pending.push({ node: decl, status: "fix", message });
      }
    }
    const callables = callablesOf(file);
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      const target = Node.isIdentifier(callee) ? callables.get(callee.getText()) : undefined;
      for (const param of idParameters(call, target, ids)) {
        if (!pending.some((p) => p.node === param)) {
          pending.push({ node: param, status: "fix", message });
        }
      }
    }
    return flushHits(ctx, file, "C-readonly-ids", pending);
  },
};

export const configShapeType: RuleImpl = {
  source(file, ctx) {
    return renameImported(ctx, file, "C-config-shape-type", {
      from: "ConfigShape",
      to: "SettingsShape",
      modules: [SDK],
    });
  },
};

export const fieldType: RuleImpl = {
  source(file, ctx) {
    const fields = new Set(localsOf(file, [SDK], "Field"));
    const zods = new Set(localsOf(file, [SDK], "z"));
    const pending: Pending[] = [];
    for (const ref of file.getDescendantsOfKind(SyntaxKind.TypeReference)) {
      const name = ref.getTypeName();
      const named = Node.isIdentifier(name) && fields.has(name.getText());
      const qualified = Node.isQualifiedName(name) && zods.has(name.getLeft().getText());
      if (named || qualified)
        pending.push({ node: ref, status: "fix", message: ruleWhy("C-field-type") });
    }
    return flushHits(ctx, file, "C-field-type", pending);
  },
};

function dropProperties(file: SourceFile, names: readonly string[]): Edit[] {
  const edits: Edit[] = [];
  for (const object of manifestObjects(file)) {
    for (const name of names) {
      const prop = propertyNamed(object, name);
      if (!prop) continue;
      const { start, end } = removeProperty(object, prop);
      edits.push({ start, end, text: "", status: "done" });
    }
  }
  return edits;
}

export const inlineSdk: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-inline-sdk", () => ({
      edits: dropProperties(file, ["sdkVersion"]),
      held: [],
    }));
  },
};

export const manifestDerived: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-manifest-derived", () => ({
      edits: dropProperties(file, ["schema", "defaultConfig", "cssUrl"]),
      held: [],
    }));
  },
};

function returnedExpressions(fn: Node): Node[] {
  if (Node.isArrowFunction(fn) && !Node.isBlock(fn.getBody())) return [fn.getBody()];
  return fn
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter((ret) => ret.getFirstAncestor((a) => Node.isFunctionLikeDeclaration(a)) === fn)
    .flatMap((ret) => (ret.getExpression() ? [ret.getExpression() as Node] : []));
}

function plainValue(expr: Node): boolean {
  if (Node.isParenthesizedExpression(expr)) return plainValue(expr.getExpression());
  if (Node.isConditionalExpression(expr)) {
    return plainValue(expr.getWhenTrue()) || plainValue(expr.getWhenFalse());
  }
  return (
    Node.isStringLiteral(expr) ||
    Node.isNumericLiteral(expr) ||
    Node.isNoSubstitutionTemplateLiteral(expr) ||
    expr.getKind() === SyntaxKind.TrueKeyword ||
    expr.getKind() === SyntaxKind.FalseKeyword
  );
}

export const componentReturn: RuleImpl = {
  source(file, ctx) {
    const pending: Pending[] = [];
    const message = ruleWhy("C-component-return");
    for (const object of defineWidgetObjects(file)) {
      const prop = propertyNamed(object, "component");
      let fn: Node | undefined;
      if (prop && Node.isPropertyAssignment(prop)) fn = prop.getInitializer();
      else if (prop && Node.isShorthandPropertyAssignment(prop))
        fn = file.getFunction(prop.getName());
      if (fn && Node.isIdentifier(fn)) fn = file.getFunction(fn.getText());
      if (!fn || !Node.isFunctionLikeDeclaration(fn)) continue;
      const declared = fn.getReturnTypeNode()?.getText();
      if (declared === "any" || returnedExpressions(fn).some(plainValue)) {
        pending.push({ node: fn, status: "fix", message });
      }
    }
    return flushHits(ctx, file, "C-component-return", pending);
  },
};

const PRIMITIVE_SCHEMAS = new Set(["string", "number", "boolean"]);

function simpleSchema(expr: Node, roots: ReadonlySet<string>): boolean {
  if (!Node.isCallExpression(expr)) return false;
  const callee = expr.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const base = callee.getExpression();
  if (!Node.isIdentifier(base) || !roots.has(base.getText())) return false;
  const args = expr.getArguments();
  if (PRIMITIVE_SCHEMAS.has(callee.getName())) return args.length === 0;
  if (callee.getName() !== "array" || args.length !== 1) return false;
  const inner = args[0];
  return (
    inner !== undefined &&
    Node.isCallExpression(inner) &&
    simpleSchema(inner, roots) &&
    inner.getExpression().getText().endsWith(".string")
  );
}

function chainTop(id: Node): Node {
  let cur: Node = id;
  for (;;) {
    const parent = cur.getParent();
    if (
      parent &&
      ((Node.isPropertyAccessExpression(parent) && parent.getExpression() === cur) ||
        (Node.isCallExpression(parent) && parent.getExpression() === cur))
    ) {
      cur = parent;
    } else return cur;
  }
}

const ZOD_HELD = "SDK 2 has no zod. Pass an accept guard that returns the value or undefined.";

function zodState(file: SourceFile, roots: ReadonlySet<string>, plan: Plan): Set<Node> {
  const inState = new Set<Node>();
  for (const call of importedCalls(file, [SDK], "useWidgetState")) {
    const [, schema, fallback] = call.getArguments();
    if (!schema || !fallback || !rootOf(schema) || !roots.has(rootOf(schema) ?? "")) continue;
    inState.add(schema);
    if (simpleSchema(schema, roots)) {
      plan.edits.push({
        start: schema.getStart(),
        end: fallback.getStart(),
        text: "",
        status: "done",
      });
    } else {
      plan.held.push({ start: call.getStart(), status: "fix", message: ZOD_HELD });
    }
  }
  return inState;
}

function looseZod(file: SourceFile, inState: ReadonlySet<Node>, plan: Plan): void {
  const seen = new Set<number>();
  for (const id of importedReads(file, [SDK], "z")) {
    const top = chainTop(id);
    const inside = top.getAncestors().some((a) => inState.has(a)) || inState.has(top);
    if (inside || seen.has(top.getStart())) continue;
    const edited = top.getFirstAncestor((a) =>
      plan.edits.some((e) => e.start <= a.getStart() && a.getEnd() <= e.end),
    );
    if (edited) continue;
    seen.add(top.getStart());
    plan.held.push({ start: top.getStart(), status: "fix", message: ZOD_HELD });
  }
}

export const zodRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-zod", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const roots = new Set(localsOf(file, [SDK], "z"));
      if (!roots.size) return plan;
      looseZod(file, zodState(file, roots, plan), plan);
      if (plan.edits.length) imports.prune([SDK], "z");
      return plan;
    });
  },
};
