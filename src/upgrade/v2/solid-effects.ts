import {
  type CallExpression,
  type JsxAttribute,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { type Edit, type Held, type Plan, rewriteFile } from "./solid-edit";
import {
  asOperand,
  CORE,
  callsOf,
  enclosingFunction,
  type FunctionNode,
  isComponentFunction,
  isFunctionNode,
  localNames,
  ruleWhy,
} from "./solid-kit";
import { isAccessorCall, isSetterCall, isStoreOrProps } from "./solid-reactive";

const EFFECT_NAMES = ["createEffect", "createRenderEffect"] as const;

function effectCalls(file: SourceFile, names: readonly string[]): CallExpression[] {
  return callsOf(
    file,
    names.flatMap((name) => localNames(file, [CORE], name)),
  );
}

const ON_HELD =
  "on is gone. Pass the dependency as the compute step of createEffect, or read it in a createMemo.";

function computeOf(deps: Node | undefined): string | undefined {
  if (!deps) return undefined;
  if (Node.isIdentifier(deps) || isFunctionNode(deps)) return deps.getText();
  if (!Node.isArrayLiteralExpression(deps)) return undefined;
  const reads: string[] = [];
  for (const el of deps.getElements()) {
    if (Node.isIdentifier(el)) reads.push(`${el.getText()}()`);
    else if (isFunctionNode(el) && !el.getParameters().length && !Node.isBlock(el.getBody())) {
      reads.push(asOperand(el.getBody()));
    } else return undefined;
  }
  return `() => [${reads.join(", ")}]`;
}

/** The `on(deps, fn, opts)` call an effect wraps, rewritten to the compute and apply pair, when its shape allows. */
function onEdit(
  call: CallExpression,
  onLocals: readonly string[],
): { only: Node; edit: Edit } | undefined {
  const [only, ...more] = call.getArguments();
  if (more.length || !only || !Node.isCallExpression(only)) return undefined;
  if (!onLocals.includes(only.getExpression().getText())) return undefined;
  const [deps, fn, opts, ...extra] = only.getArguments();
  const compute = computeOf(deps);
  const arity = isFunctionNode(fn) ? fn.getParameters().length : 0;
  const returns =
    isFunctionNode(fn) &&
    fn
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .some((ret) => ret.getExpression() && enclosingFunction(ret) === fn);
  if (compute === undefined || !fn || extra.length || arity > 2 || returns) return undefined;
  return {
    only,
    edit: {
      start: only.getStart(),
      end: only.getEnd(),
      text: [compute, fn.getText(), ...(opts ? [opts.getText()] : [])].join(", "),
      status: "done",
    },
  };
}

export const effectOn: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-effect-on", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const onLocals = localNames(file, [CORE], "on");
      if (!onLocals.length) return plan;
      const handled = new Set<Node>();
      for (const call of effectCalls(file, EFFECT_NAMES)) {
        const found = onEdit(call, onLocals);
        if (!found) continue;
        handled.add(found.only);
        plan.edits.push(found.edit);
      }
      for (const call of callsOf(file, onLocals)) {
        if (!handled.has(call)) {
          plan.held.push({ start: call.getStart(), status: "fix", message: ON_HELD });
        }
      }
      if (plan.edits.length) imports.prune([CORE], "on");
      return plan;
    });
  },
};

const GLOBAL_SAFE = new Set([
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "queueMicrotask",
]);

function declaredInProject(node: Node): boolean {
  const decls = node.getSymbol()?.getDeclarations() ?? [];
  if (!decls.length) return true;
  return decls.some((decl) => {
    const source = decl.getSourceFile();
    return (
      !source.isDeclarationFile() && !source.isInNodeModules() && !source.isFromExternalLibrary()
    );
  });
}

function isSolidName(file: SourceFile, name: string): boolean {
  return file.getImportDeclarations().some((decl) => {
    const module = decl.getModuleSpecifierValue();
    const solid =
      module === "solid-js" ||
      module === "solid-js/store" ||
      module === "solid-js/web" ||
      module === "@solidjs/web" ||
      module.startsWith("@glasshome/widget-sdk");
    return (
      solid &&
      decl
        .getNamedImports()
        .some((spec) => (spec.getAliasNode()?.getText() ?? spec.getName()) === name)
    );
  });
}

function isSafeCall(call: CallExpression): boolean {
  if (isAccessorCall(call) || isSetterCall(call)) return true;
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) {
    if (GLOBAL_SAFE.has(callee.getText()) || isSolidName(call.getSourceFile(), callee.getText())) {
      return true;
    }
  }
  return !declaredInProject(callee);
}

interface Read {
  text: string;
  conditional: boolean;
  nested: boolean;
}

const BRANCHING = new Set([
  SyntaxKind.CaseClause,
  SyntaxKind.DefaultClause,
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.TryStatement,
]);

function isConditional(node: Node, root: Node): boolean {
  let current: Node = node;
  for (let parent = node.getParent(); parent && current !== root; parent = parent.getParent()) {
    if (Node.isIfStatement(parent) && current !== parent.getExpression()) return true;
    if (Node.isConditionalExpression(parent) && current !== parent.getCondition()) return true;
    if (
      Node.isBinaryExpression(parent) &&
      ["&&", "||", "??"].includes(parent.getOperatorToken().getText()) &&
      current === parent.getRight()
    ) {
      return true;
    }
    if (BRANCHING.has(parent.getKind())) return true;
    current = parent;
  }
  return false;
}

function isNested(node: Node, fn: Node): boolean {
  return enclosingFunction(node) !== fn;
}

function inCleanup(node: Node, fn: Node, cleanups: readonly string[]): boolean {
  let parent = node.getParent();
  while (parent && parent !== fn) {
    if (Node.isCallExpression(parent) && cleanups.includes(parent.getExpression().getText())) {
      return true;
    }
    parent = parent.getParent();
  }
  return false;
}

interface Analysis {
  reads: Read[];
  unknown: string[];
}

/** The store or props read a member access makes, when the access is the whole chain and not a call or a write. */
function trackedAccess(node: Node): string | undefined {
  const parent = node.getParent();
  const inner =
    (Node.isPropertyAccessExpression(parent) || Node.isElementAccessExpression(parent)) &&
    parent.getExpression() === node;
  const callee = Node.isCallExpression(parent) && parent.getExpression() === node;
  const target = Node.isBinaryExpression(parent) && parent.getLeft() === node;
  let root: Node = node;
  while (Node.isPropertyAccessExpression(root) || Node.isElementAccessExpression(root)) {
    root = root.getExpression();
  }
  return !inner && !callee && !target && isStoreOrProps(root) ? node.getText() : undefined;
}

type Seen = { read: string } | { unknown: string } | undefined;

function seenAt(node: Node, cleanups: readonly string[]): Seen {
  if (Node.isCallExpression(node)) {
    if (cleanups.includes(node.getExpression().getText())) return undefined;
    if (isAccessorCall(node)) return { read: `${node.getExpression().getText()}()` };
    return isSafeCall(node) ? undefined : { unknown: node.getExpression().getText() };
  }
  if (Node.isPropertyAccessExpression(node) || Node.isElementAccessExpression(node)) {
    const text = trackedAccess(node);
    return text === undefined ? undefined : { read: text };
  }
  return undefined;
}

function analyze(fn: FunctionNode, cleanups: readonly string[]): Analysis {
  const reads: Read[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const node of fn.getBody().getDescendants()) {
    if (inCleanup(node, fn, cleanups)) continue;
    const found = seenAt(node, cleanups);
    if (!found) continue;
    if ("unknown" in found) {
      unknown.push(found.unknown);
    } else if (!seen.has(found.read)) {
      seen.add(found.read);
      reads.push({
        text: found.read,
        conditional: isConditional(node, fn),
        nested: isNested(node, fn),
      });
    }
  }
  return { reads, unknown };
}

function cleanupStatement(
  fn: FunctionNode,
  cleanups: readonly string[],
): CallExpression | undefined {
  const body = fn.getBody();
  if (!Node.isBlock(body)) return undefined;
  const calls = body
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((c) => cleanups.includes(c.getExpression().getText()));
  const last = body.getStatements().at(-1);
  const call = calls[0];
  const own = body
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .some((ret) => enclosingFunction(ret) === fn);
  if (calls.length !== 1 || !call || own) return undefined;
  return last &&
    Node.isExpressionStatement(last) &&
    last.getExpression() === call &&
    call.getArguments().length === 1
    ? call
    : undefined;
}

function applyText(fn: FunctionNode, cleanup: CallExpression | undefined): string {
  const body = fn.getBody();
  const base = fn.getText();
  const from = fn.getStart();
  if (!Node.isBlock(body)) {
    const head = base.slice(0, body.getStart() - from);
    return `${head}{ ${body.getText()}; }`;
  }
  const statement = cleanup?.getParent();
  const arg = cleanup?.getArguments()[0];
  if (!statement || !arg) return base;
  return (
    base.slice(0, statement.getStart() - from) +
    `return ${arg.getText()};` +
    base.slice(statement.getEnd() - from)
  );
}

function splitMessage(
  always: boolean,
  sure: boolean,
  unknown: readonly string[],
  stray: boolean,
): string | undefined {
  if (always) return ruleWhy("S2-effect-render");
  if (sure) return undefined;
  if (unknown.length) {
    return `Split into compute and apply. ${unknown[0]} now runs untracked; if a signal it reads should re-run this, read it in the compute step.`;
  }
  return stray
    ? "Split into compute and apply. Return the cleanup from the apply step instead of calling onCleanup."
    : "Split into compute and apply. A read inside a branch or a nested function is not tracked the way it was; read it in the compute step.";
}

function splitEdit(
  fn: FunctionNode,
  cleanups: readonly string[],
  always: boolean,
): { edit: Edit; cleanup: CallExpression | undefined } {
  const { reads, unknown } = analyze(fn, cleanups);
  const cleanup = cleanupStatement(fn, cleanups);
  const stray =
    cleanups.length > 0 &&
    !cleanup &&
    fn
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .some((c) => cleanups.includes(c.getExpression().getText()));
  const sure =
    !always && !unknown.length && !stray && reads.every((r) => !r.conditional && !r.nested);
  const message = splitMessage(always, sure, unknown, stray);
  return {
    cleanup,
    edit: {
      start: fn.getStart(),
      end: fn.getEnd(),
      text: `() => [${reads.map((r) => r.text).join(", ")}], ${applyText(fn, cleanup)}`,
      status: sure ? "done" : "check",
      ...(message === undefined ? {} : { message }),
    },
  };
}

function splitEffects(
  rule: "S2-effect-split" | "S2-effect-render",
  names: readonly string[],
  always: boolean,
): RuleImpl {
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, rule, (_file, imports) => {
        const plan: Plan = { edits: [], held: [] };
        const cleanups = localNames(file, [CORE], "onCleanup");
        const onLocals = localNames(file, [CORE], "on");
        for (const call of effectCalls(file, names)) {
          const [fn, ...more] = call.getArguments();
          if (more.length || !fn) continue;
          if (Node.isCallExpression(fn) && onLocals.includes(fn.getExpression().getText()))
            continue;
          if (!isFunctionNode(fn) || fn.isAsync() || fn.getParameters().length) {
            plan.held.push({
              start: call.getStart(),
              status: "fix",
              message: "Pass a compute function and an apply function by hand.",
            });
            continue;
          }
          const { edit, cleanup } = splitEdit(fn, cleanups, always);
          if (cleanup) imports.prune([CORE], "onCleanup");
          plan.edits.push(edit);
        }
        return plan;
      });
    },
  };
}

export const effectSplit = splitEffects("S2-effect-split", ["createEffect"], false);
export const effectRender = splitEffects("S2-effect-render", ["createRenderEffect"], true);

export const computedRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-computed", () => ({
      edits: [],
      held: callsOf(file, localNames(file, [CORE], "createComputed")).map((call): Held => ({
        start: call.getStart(),
        status: "fix",
        message: ruleWhy("S2-computed"),
      })),
    }));
  },
};

export const applyBlock: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-apply-block", () => {
      const edits: Edit[] = [];
      for (const call of effectCalls(file, EFFECT_NAMES)) {
        const apply = call.getArguments()[1];
        if (!apply || !Node.isArrowFunction(apply)) continue;
        const body = apply.getBody();
        if (Node.isBlock(body) || isFunctionNode(body)) continue;
        edits.push({
          start: body.getStart(),
          end: body.getEnd(),
          text: `{ ${body.getText()}; }`,
          status: "done",
        });
      }
      return { edits, held: [] };
    });
  },
};

const CREATORS = [
  "createSignal",
  "createMemo",
  "createEffect",
  "createRenderEffect",
  "createStore",
  "createProjection",
  "createOptimistic",
  "createOptimisticStore",
  "createDeferred",
];

const CLEANUP_HELD =
  "Return the cleanup from the callback: onSettled(() => { ...; return () => stop(); }).";

export const onMountRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-on-mount", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const creators = CREATORS.flatMap((name) => localNames(file, [CORE], name));
      const cleanups = localNames(file, [CORE], "onCleanup");
      for (const call of callsOf(file, localNames(file, [CORE], "onMount"))) {
        const [fn, ...more] = call.getArguments();
        const held = (message: string) =>
          plan.held.push({ start: call.getStart(), status: "fix", message });
        if (more.length || !isFunctionNode(fn) || fn.getParameters().length) {
          held("Pass onSettled an inline function; a function it returns runs as cleanup.");
          continue;
        }
        const inner = fn.getDescendantsOfKind(SyntaxKind.CallExpression);
        if (inner.some((c) => creators.includes(c.getExpression().getText()))) {
          held("Create signals, memos, effects and stores in the component body.");
          continue;
        }
        const own = fn
          .getDescendantsOfKind(SyntaxKind.ReturnStatement)
          .some((ret) => ret.getExpression() && enclosingFunction(ret) === fn);
        const cleanup = cleanupStatement(fn, cleanups);
        const anyCleanup = inner.some((c) => cleanups.includes(c.getExpression().getText()));
        if (own || (anyCleanup && !cleanup)) {
          held(CLEANUP_HELD);
          continue;
        }
        const local = imports.local("onSettled", [CORE], CORE);
        if (local === undefined) {
          held("onSettled is already a name here. Rewrite this by hand.");
          continue;
        }
        const callee = call.getExpression();
        plan.edits.push(
          { start: callee.getStart(), end: callee.getEnd(), text: local, status: "done" },
          { start: fn.getStart(), end: fn.getEnd(), text: applyText(fn, cleanup) },
        );
        imports.prune([CORE], "onMount");
        if (cleanup) imports.prune([CORE], "onCleanup");
      }
      return plan;
    });
  },
};

const MEASURE = /^(offset|client|scroll)[A-Z]/;

function measures(fn: FunctionNode): boolean {
  const first = fn.getParameters()[0]?.getNameNode();
  if (!first || !Node.isIdentifier(first)) return false;
  return fn.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).some((access) => {
    const target = access.getExpression();
    if (!Node.isIdentifier(target) || target.getText() !== first.getText()) return false;
    return MEASURE.test(access.getName()) || access.getName() === "getBoundingClientRect";
  });
}

export const refTiming: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-ref-timing", () => {
      const held: Held[] = [];
      for (const attr of file.getDescendantsOfKind(SyntaxKind.JsxAttribute) as JsxAttribute[]) {
        if (attr.getNameNode().getText() !== "ref") continue;
        const init = attr.getInitializer();
        const expr = init && Node.isJsxExpression(init) ? init.getExpression() : undefined;
        if (isFunctionNode(expr) && measures(expr)) {
          held.push({ start: attr.getStart(), status: "fix", message: ruleWhy("S2-ref-timing") });
        }
      }
      return { edits: [], held };
    });
  },
};

const ROOT_OWNERS = [
  "createEffect",
  "createMemo",
  "createRenderEffect",
  "createComputed",
  "createTrackedEffect",
];

function ownsRoot(call: CallExpression, file: SourceFile): boolean {
  const fn = enclosingFunction(call);
  if (!fn) return false;
  if (isComponentFunction(fn)) return true;
  const parent = fn.getParent();
  if (!Node.isCallExpression(parent)) return false;
  const callee = parent.getExpression().getText();
  const owners = [...ROOT_OWNERS, "createRoot"].flatMap((name) => localNames(file, [CORE], name));
  return owners.includes(callee);
}

export const createRootRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-create-root", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [CORE], "createRoot"))) {
        if (!ownsRoot(call, file)) continue;
        const local = imports.local("runWithOwner", [CORE], CORE);
        if (local === undefined) {
          plan.held.push({
            start: call.getStart(),
            status: "fix",
            message: "runWithOwner is already a name here. Rewrite this by hand.",
          });
          continue;
        }
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: `${local}(null, () => ${call.getText()})`,
          status: "check",
          message: ruleWhy("S2-create-root"),
        });
      }
      return plan;
    });
  },
};
