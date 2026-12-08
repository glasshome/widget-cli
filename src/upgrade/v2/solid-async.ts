import { type CallExpression, Node, SyntaxKind } from "ts-morph";
import type { RuleImpl } from "./engine";
import { type Held, type Plan, rewriteFile } from "./solid-edit";
import {
  CORE,
  callsOf,
  enclosingFunction,
  isComponentFunction,
  isFunctionNode,
  localNames,
  ruleWhy,
  WEB,
} from "./solid-kit";
import { isSetterCall, setterGetters } from "./solid-reactive";

type ListRule = "S2-resource" | "S2-transition" | "S2-selector";

function listCalls(rule: ListRule, names: readonly string[]): RuleImpl {
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, rule, () => {
        const locals = names.flatMap((name) => localNames(file, [CORE], name));
        const held: Held[] = callsOf(file, locals).map((call) => ({
          start: call.getStart(),
          status: "fix",
          message: ruleWhy(rule),
        }));
        return { edits: [], held };
      });
    },
  };
}

export const resourceRule = listCalls("S2-resource", ["createResource"]);
export const transitionRule = listCalls("S2-transition", ["startTransition", "useTransition"]);
export const selectorRule = listCalls("S2-selector", ["createSelector"]);

function isPropsChain(node: Node, props: string): boolean {
  let current = node;
  while (Node.isPropertyAccessExpression(current) || Node.isElementAccessExpression(current)) {
    current = current.getExpression();
  }
  return current !== node && Node.isIdentifier(current) && current.getText() === props;
}

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

/** The initializers in a component body that read a props member once, where Solid 2 would freeze it. */
function propsInitializers(fn: Node): Node[] {
  if (
    !Node.isFunctionDeclaration(fn) &&
    !Node.isArrowFunction(fn) &&
    !Node.isFunctionExpression(fn)
  )
    return [];
  const first = fn.getParameters()[0]?.getNameNode();
  const body = fn.getBody();
  if (!first || !Node.isIdentifier(first) || !body || !Node.isBlock(body)) return [];
  return body
    .getStatements()
    .filter(Node.isVariableStatement)
    .flatMap((statement) => statement.getDeclarations())
    .flatMap((decl) => decl.getInitializer() ?? [])
    .filter((init) => isPropsChain(init, first.getText()));
}

function frozenReads(imports: PlanImports, plan: Plan, fn: Node): void {
  for (const init of propsInitializers(fn)) {
    const local = imports.local("untrack", [CORE, WEB], CORE);
    if (local === undefined) continue;
    plan.edits.push({
      start: init.getStart(),
      end: init.getEnd(),
      text: `${local}(() => ${init.getText()})`,
      status: "check",
      message: ruleWhy("S2-frozen-prop"),
    });
  }
}

export const frozenProp: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-frozen-prop", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const fns = [
        ...file.getDescendantsOfKind(SyntaxKind.FunctionDeclaration),
        ...file.getDescendantsOfKind(SyntaxKind.ArrowFunction),
        ...file.getDescendantsOfKind(SyntaxKind.FunctionExpression),
      ].filter((fn) => isComponentFunction(fn));
      for (const fn of fns) frozenReads(imports, plan, fn);
      return plan;
    });
  },
};

export const signalFn: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-signal-fn", () => {
      const held: Held[] = [];
      for (const call of callsOf(file, localNames(file, [CORE], "createSignal"))) {
        const initial = call.getArguments()[0];
        if (!initial) continue;
        if (isFunctionNode(initial)) {
          const [declared] = call.getTypeArguments();
          if (declared && !declared.getType().getCallSignatures().length) continue;
          const returned = initial.getReturnType();
          if (returned.getNonNullableType().getCallSignatures().length) continue;
          held.push({
            start: call.getStart(),
            status: "fix",
            message:
              "Solid 2 reads a function argument as a derived signal. If this stores a function, write createSignal(() => fn).",
          });
        } else if (initial.getType().getNonNullableType().getCallSignatures().length) {
          held.push({ start: call.getStart(), status: "fix", message: ruleWhy("S2-signal-fn") });
        }
      }
      return { edits: [], held };
    });
  },
};

function writesWhileComputing(call: CallExpression, memos: readonly string[]): boolean {
  const fn = enclosingFunction(call);
  if (!fn) return false;
  if (isComponentFunction(fn)) return true;
  const parent = fn.getParent();
  return Node.isCallExpression(parent) && memos.includes(parent.getExpression().getText());
}

export const ownedWrite: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-owned-write", () => {
      const memos = localNames(file, [CORE], "createMemo");
      const held: Held[] = file
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .filter((call) => isSetterCall(call) && writesWhileComputing(call, memos))
        .map((call) => ({
          start: call.getStart(),
          status: "fix" as const,
          message: ruleWhy("S2-owned-write"),
        }));
      return { edits: [], held };
    });
  },
};

function plainValue(node: Node | undefined): string | undefined {
  return node &&
    (Node.isIdentifier(node) || Node.isNumericLiteral(node) || Node.isStringLiteral(node))
    ? node.getText()
    : undefined;
}

export const readAfterWrite: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-read-after-write", () => {
      const held: Held[] = [];
      const pairs = setterGetters(file);
      const flushes = localNames(file, [CORE], "flush");
      const fns = file
        .getDescendants()
        .filter(
          (n) =>
            Node.isArrowFunction(n) ||
            Node.isFunctionExpression(n) ||
            Node.isFunctionDeclaration(n),
        );
      for (const fn of fns) {
        const dirty = new Map<string, string>();
        const writing: [number, number][] = [];
        const calls = fn
          .getDescendantsOfKind(SyntaxKind.CallExpression)
          .filter((call) => enclosingFunction(call) === fn);
        for (const call of calls) {
          const callee = call.getExpression().getText();
          const getter = pairs.get(callee);
          if (writing.some(([from, to]) => call.getStart() >= from && call.getEnd() <= to))
            continue;
          if (getter !== undefined) {
            writing.push([call.getStart(), call.getEnd()]);
            dirty.set(getter, plainValue(call.getArguments()[0]) ?? "the value you wrote");
          } else if (flushes.includes(callee)) {
            dirty.clear();
          } else if (dirty.has(callee) && !call.getArguments().length) {
            held.push({
              start: call.getStart(),
              status: "fix",
              message: `${callee}() reads the old value until flush. Use ${dirty.get(callee)}, or call flush() first.`,
            });
          }
        }
      }
      return { edits: [], held };
    });
  },
};
