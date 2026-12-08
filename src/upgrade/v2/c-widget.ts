import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import type { RuleImpl } from "./engine";
import { Hoister, importedCalls, localsOf, scopeFunction, SDK, WIDGET } from "./sdk-kit";
import { callRule, lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { CORE, ruleWhy } from "./solid-kit";

export const useWidgetContext: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-use-widget-context", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of importedCalls(file, [SDK], "useWidgetContext")) {
        const local = imports.local("useWidget", [SDK], SDK);
        if (local === undefined) continue;
        const callee = call.getExpression();
        plan.edits.push({
          start: callee.getStart(),
          end: callee.getEnd(),
          text: local,
          status: "done",
        });
      }
      if (plan.edits.length) imports.prune([SDK], "useWidgetContext");
      return plan;
    });
  },
};

export const useWidgetDimensions = callRule({
  rule: "C-use-widget-dimensions",
  hook: "useWidgetDimensions",
  door: WIDGET,
  text: (_call, widget) => `${widget}.size`,
});

export const useReducedMotion = callRule({
  rule: "C-use-widget-reduced-motion",
  hook: "useReducedMotion",
  door: WIDGET,
  text: (_call, widget) => `${widget}.reducedMotion`,
});

export const isDarkRule = callRule({
  rule: "C-use-widget-is-dark",
  hook: "isDark",
  door: WIDGET,
  held: true,
  text: (call, widget) => wrapped(call, `${widget}.colorScheme() === "dark"`),
});

export const assetRule = callRule({
  rule: "C-use-widget-asset",
  hook: "asset",
  door: WIDGET,
  held: true,
  callee: (widget) => `${widget}.asset`,
});

function rootName(expr: Node): string | undefined {
  let cur: Node = expr;
  while (
    Node.isCallExpression(cur) ||
    Node.isPropertyAccessExpression(cur) ||
    Node.isParenthesizedExpression(cur)
  ) {
    cur = cur.getExpression();
  }
  return Node.isIdentifier(cur) ? cur.getText() : undefined;
}

export const useWidgetState = callRule({
  rule: "C-use-widget-state",
  hook: "useWidgetState",
  door: WIDGET,
  accept(call) {
    const schema = call.getArguments()[1];
    const zeds = localsOf(call.getSourceFile(), [SDK], "z");
    return call.getArguments().length >= 2 && !(schema && zeds.includes(rootName(schema) ?? ""));
  },
  callee: (widget) => `${widget}.state`,
});

function signalPattern(file: SourceFile, name: string) {
  for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const pattern = decl.getNameNode();
    const init = decl.getInitializer();
    if (!Node.isArrayBindingPattern(pattern) || !init || !Node.isCallExpression(init)) continue;
    if (!localsOf(file, [CORE], "createSignal").includes(init.getExpression().getText())) continue;
    const [read, write] = pattern.getElements();
    if (read && Node.isBindingElement(read) && read.getName() === name) {
      return { decl, setter: write && Node.isBindingElement(write) ? write.getName() : undefined };
    }
  }
  return undefined;
}

function isRoot(element: Node): boolean {
  const parent = element.getParent();
  if (Node.isParenthesizedExpression(parent)) return isRoot(parent);
  return Node.isReturnStatement(parent) || Node.isArrowFunction(parent);
}

function attributeRange(attr: Node): { start: number; end: number } {
  const text = attr.getSourceFile().getFullText();
  let start = attr.getStart();
  while (start > 0 && /[ \t]/.test(text[start - 1] ?? "")) start -= 1;
  return { start, end: attr.getEnd() };
}

export const useIntersection: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-use-widget-intersection", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const message = ruleWhy("C-use-widget-intersection");
      for (const call of importedCalls(file, [SDK], "useIntersectionPause")) {
        const bound = hoister.bind(call, WIDGET);
        if (bound === undefined) continue;
        const arrow = `() => !${bound}.visible()`;
        const arg = call.getArguments()[0];
        const signal =
          arg && Node.isIdentifier(arg) ? signalPattern(file, arg.getText()) : undefined;
        let status: Edit["status"] = "check";
        const extra: Edit[] = [];
        if (arg && Node.isIdentifier(arg) && signal) {
          const reads = file
            .getDescendantsOfKind(SyntaxKind.Identifier)
            .filter(
              (id) =>
                [arg.getText(), signal.setter].includes(id.getText()) &&
                id !== arg &&
                id.getFirstAncestorByKind(SyntaxKind.BindingElement) === undefined &&
                !isTagName(id),
            );
          const refs = reads.flatMap((id) => {
            const attr = id.getParent()?.getParent();
            return Node.isJsxAttribute(attr) && attr.getNameNode().getText() === "ref"
              ? [attr]
              : [];
          });
          if (reads.length === refs.length) {
            const elements = refs.map((attr) =>
              attr.getFirstAncestor(
                (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
              ),
            );
            const onShell = elements.every((el) => {
              const tag =
                el && (Node.isJsxOpeningElement(el) || Node.isJsxSelfClosingElement(el))
                  ? el.getTagNameNode().getText()
                  : "";
              const root = el && Node.isJsxOpeningElement(el) ? el.getParent() : el;
              return (
                localsOf(file, [SDK], "Widget").includes(tag) ||
                (root !== undefined && isRoot(root))
              );
            });
            if (onShell) status = "done";
            const statement = signal.decl.getFirstAncestorByKind(SyntaxKind.VariableStatement);
            if (statement?.getDeclarations().length === 1) {
              const { start, end } = lineRange(statement);
              extra.push({ start, end, text: "" });
            }
            for (const attr of refs) extra.push({ ...attributeRange(attr), text: "" });
          }
        }
        plan.edits.push(
          {
            start: call.getStart(),
            end: call.getEnd(),
            text: wrapped(call, arrow),
            status,
            ...(status === "check" ? { message } : {}),
          },
          ...extra,
        );
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) {
        imports.prune([SDK], "useIntersectionPause");
        imports.prune([CORE], "createSignal");
      }
      return plan;
    });
  },
};

export const useWidgetDialog: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-use-widget-dialog", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of importedCalls(file, [SDK], "useWidgetDialog")) {
        const parent = call.getParent();
        const statement = parent?.getParent()?.getParent();
        const own: Node[] = [];
        if (Node.isVariableDeclaration(parent)) {
          const name = parent.getNameNode();
          own.push(name, ...name.getDescendantsOfKind(SyntaxKind.Identifier));
        } else if (!Node.isExpressionStatement(parent)) continue;
        const names = own.filter(Node.isIdentifier).map((id) => id.getText());
        const read = (scopeFunction(call) ?? file)
          .getDescendantsOfKind(SyntaxKind.Identifier)
          .some((id) => names.includes(id.getText()) && !own.includes(id) && !isBindingKey(id));
        if (read) continue;
        const target = Node.isExpressionStatement(parent) ? parent : statement;
        if (!target || (!Node.isVariableStatement(target) && !Node.isExpressionStatement(target)))
          continue;
        const { start, end } = lineRange(target);
        plan.edits.push({ start, end, text: "", status: "done" });
      }
      if (plan.edits.length) imports.prune([SDK], "useWidgetDialog");
      return plan;
    });
  },
};

function isTagName(id: Node): boolean {
  const parent = id.getParent();
  return (
    Node.isJsxOpeningElement(parent) ||
    Node.isJsxClosingElement(parent) ||
    Node.isJsxSelfClosingElement(parent)
  );
}

function isBindingKey(id: Node): boolean {
  const parent = id.getParent();
  return Node.isBindingElement(parent) && parent.getPropertyNameNode() === id;
}
