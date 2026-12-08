import { type JsxFragment, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { dialogTags, emptyPlan } from "./dialog-kit";
import type { RuleContext, RuleImpl } from "./engine";
import { attrNamed, type JsxTag, openingOf, propertyKey, tagText } from "./jsx-tools";
import { importedCalls, scopeFunction, SDK } from "./sdk-kit";
import { removeProperty } from "./sdk-syntax";
import {
  classifyDialog,
  type DialogHook,
  dialogHooksIn,
  fragmentKids,
  movedNames,
  retireHooks,
} from "./sheet-kit";
import { localReferences } from "./ast";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";
import {
  type ComponentFn,
  columnOf,
  headNameText,
  importedFromRelative,
  insertAt,
  layered,
  returnedExpression,
  rendersWidget,
  shifted,
  sheetAbsentShape,
  unwrapParens,
  widgetComponents,
  widgetNameOf,
  widgetTags,
} from "./widget-kit";

const NO_WRAP = "Render your widget inside <Widget>.";
const MOUNTED =
  "The sheet now stays mounted between opens: onMount, onCleanup and effects in its content run once, not per open. Check what it holds.";
const GENERIC = "Move sheet, sheetSize and debug onto <Widget>; WidgetDialog leaves the entry.";
const HOLD_GONE =
  "<Widget> holds to open the sheet, so the hold left your own gesture config. To keep a hold of your own, pass hold={() => {}} on <Widget>.";

const isWidgetTag = (file: SourceFile, node: Node): node is JsxTag =>
  (Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node)) &&
  widgetTags(file).includes(node);

const movesSheet = (moved: readonly string[]): boolean => movedNames(moved).includes("sheet");

const conflicts = (widget: JsxTag, moved: readonly string[]): boolean =>
  movedNames(moved).some((name) => attrNamed(widget, name));

function withAttrs(file: SourceFile, site: Node, widget: JsxTag, moved: readonly string[]): string {
  const text = file.getFullText();
  const at = insertAt(widget);
  const add = moved.map((attr) => ` ${attr}`).join("");
  const joined = text.slice(widget.getStart(), at) + add + text.slice(at, widget.getEnd());
  const own = columnOf(widget);
  if (!own.alone || joined.includes("`")) return joined;
  return shifted(joined, columnOf(site).indent.length - own.indent.length) ?? joined;
}

const isFunction = (node: Node): node is ComponentFn =>
  Node.isArrowFunction(node) || Node.isFunctionExpression(node) || Node.isFunctionDeclaration(node);

function scopeOf(node: Node): ComponentFn | undefined {
  const scope = scopeFunction(node);
  return scope && isFunction(scope) ? scope : undefined;
}

function wrapExamined(file: SourceFile): ComponentFn[] {
  return widgetComponents(file).filter((fn) => !rendersWidget(file, fn));
}

/** The `hold` property of a gesture config whose only job is opening the dialog, when its hook is read only inside `root`. */
function openingHold(
  fn: ComponentFn,
  root: Node,
  openers: ReadonlySet<string>,
  call: Node,
): Node[] {
  const decl = call.getParent();
  const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
  if (!name || !Node.isIdentifier(name) || !fn.containsRange(call.getStart(), call.getEnd())) {
    return [];
  }
  const reads = localReferences(name).filter((ref) => ref !== name);
  if (!reads.every((ref) => root.containsRange(ref.getStart(), ref.getEnd()))) return [];
  const config = Node.isCallExpression(call) ? unwrapParens(call.getArguments()[0]) : undefined;
  const body = config && Node.isArrowFunction(config) ? unwrapParens(config.getBody()) : undefined;
  if (!body || !Node.isObjectLiteralExpression(body)) return [];
  return body.getProperties().filter((prop) => {
    if (propertyKey(prop) !== "hold" || !Node.isPropertyAssignment(prop)) return false;
    const value = prop.getInitializer();
    if (!value || !Node.isObjectLiteralExpression(value)) return false;
    const [only] = value.getProperties();
    const action =
      only && Node.isPropertyAssignment(only) && only.getName() === "action"
        ? only.getInitializer()
        : undefined;
    return (
      value.getProperties().length === 1 && action !== undefined && openers.has(action.getText())
    );
  });
}

function holdsOpeningDialog(
  file: SourceFile,
  fn: ComponentFn,
  root: Node,
  openers: ReadonlySet<string>,
): Node[] {
  return importedCalls(file, [SDK], "useWidgetGestures").flatMap((call) =>
    openingHold(fn, root, openers, call),
  );
}

export const widgetWrap: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-wrap", (_file, imports) => {
      const plan = emptyPlan();
      const why = ruleWhy("C-widget-wrap");
      for (const fn of wrapExamined(file)) {
        const { expr, count } = returnedExpression(fn);
        if (!expr || count !== 1) {
          plan.held.push({ start: fn.getStart(), status: "fix", message: NO_WRAP });
          continue;
        }
        plan.held.push(...wrapOne(ctx, file, fn, expr, imports, plan, why));
      }
      return plan;
    });
  },
};

/** The element a returned expression wraps, and the one WidgetDialog beside it; undefined for a shape the upgrade cannot read. */
function wrapShape(file: SourceFile, expr: Node): { root: JsxTag; dialog?: JsxTag } | undefined {
  let root: Node | undefined;
  let dialog: JsxTag | undefined;
  if (Node.isJsxElement(expr) || Node.isJsxSelfClosingElement(expr)) {
    if (dialogTags(file).includes(expr)) return undefined;
    root = expr;
  } else if (Node.isJsxFragment(expr)) {
    const kids = fragmentKids(expr);
    const dialogs = kids.filter((kid): kid is JsxTag =>
      dialogTags(file).some((tag) => tag === kid),
    );
    if (dialogs.length === 1 && kids.length === 2) {
      dialog = dialogs[0];
      root = kids.find((kid) => kid !== dialog);
    } else if (kids.length === 1) root = kids[0];
  }
  if (!root || !(Node.isJsxElement(root) || Node.isJsxSelfClosingElement(root))) return undefined;
  return dialog ? { root, dialog } : { root };
}

function dropHolds(holds: readonly Node[]): Edit[] {
  return holds.flatMap((hold) => {
    if (!Node.isPropertyAssignment(hold)) return [];
    const object = hold.getParentIfKind(SyntaxKind.ObjectLiteralExpression);
    if (!object) return [];
    return [
      { ...removeProperty(object, hold), text: "", status: "check" as const, message: HOLD_GONE },
    ];
  });
}

function wrapOne(
  ctx: RuleContext,
  file: SourceFile,
  fn: ComponentFn,
  expr: Node,
  imports: Parameters<Parameters<typeof rewriteFile>[3]>[1],
  plan: Plan,
  why: string,
): Plan["held"] {
  const unsafe = (): Plan["held"] => [{ start: expr.getStart(), status: "fix", message: NO_WRAP }];
  const shape = wrapShape(file, expr);
  if (!shape) return unsafe();
  const { root, dialog } = shape;
  if (/^[A-Z]/.test(tagText(root)) && importedFromRelative(file, tagText(root))) return unsafe();
  const local = imports.local("Widget", [SDK], SDK);
  if (local === undefined) return unsafe();
  const hooks = dialog ? dialogHooksIn(file, fn) : [];
  let moved: string[] = [];
  let dead: Node[] = [];
  let openers = new Set<string>();
  if (dialog) {
    const result = classifyDialog(dialog, hooks, undefined, widgetNameOf(ctx, file));
    if (!result.ok) return unsafe();
    moved = result.moved;
    dead = result.dead;
    openers = new Set(
      hooks.flatMap((hook) =>
        hook.items.filter((i) => i.key === "openDialog").map((i) => i.name.getText()),
      ),
    );
  }
  const holds = holdsOpeningDialog(file, fn, root, openers);
  const prune = (name: string) => imports.prune([SDK], name);
  const text = layered(expr, root, local, moved);
  const listed = !!dialog;
  plan.edits.push({
    start: expr.getStart(),
    end: expr.getEnd(),
    text,
    status: listed ? "check" : "done",
    ...(listed ? { message: movesSheet(moved) ? `${why} ${MOUNTED}` : why } : {}),
  });
  if (dialog) prune("WidgetDialog");
  plan.edits.push(...dropHolds(holds));
  plan.edits.push(
    ...retireHooks(hooks, [...dead, ...holds], new Set(["dialogProps", "openDialog"]), prune),
  );
  return [];
}

function pairOf(
  file: SourceFile,
  fragment: JsxFragment,
): { widget: JsxTag; dialog: JsxTag } | undefined {
  const kids = fragmentKids(fragment);
  if (kids.length !== 2) return undefined;
  const widget = kids.find((kid): kid is JsxTag => isWidgetTag(file, kid));
  const dialog = kids.find((kid): kid is JsxTag => dialogTags(file).some((tag) => tag === kid));
  return widget && dialog ? { widget, dialog } : undefined;
}

interface SheetMove {
  file: SourceFile;
  ctx: RuleContext;
  fragment: JsxFragment;
  pair: { widget: JsxTag; dialog: JsxTag };
  scope: ComponentFn;
  why: string;
  plan: Plan;
  prune: (name: string) => void;
}

function moveSheet(move: SheetMove): void {
  const { file, ctx, fragment, pair, scope, why, plan, prune } = move;
  const hooks: DialogHook[] = dialogHooksIn(file, scope);
  const result = classifyDialog(
    pair.dialog,
    hooks,
    headNameText(pair.widget, file),
    widgetNameOf(ctx, file),
  );
  if (!result.ok || conflicts(pair.widget, result.moved)) {
    plan.held.push({
      start: pair.dialog.getStart(),
      status: "fix",
      message: result.ok || result.reason === "tabs" ? why : GENERIC,
    });
    return;
  }
  plan.edits.push({
    start: fragment.getStart(),
    end: fragment.getEnd(),
    text: withAttrs(file, fragment, pair.widget, result.moved),
    ...(movesSheet(result.moved)
      ? { status: "check" as const, message: MOUNTED }
      : { status: "done" as const }),
  });
  prune("WidgetDialog");
  plan.edits.push(...retireHooks(hooks, result.dead, new Set(["dialogProps"]), prune));
}

export const widgetSheet: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-sheet", (_file, imports) => {
      const plan = emptyPlan();
      const why = ruleWhy("C-widget-sheet");
      const examined = wrapExamined(file);
      const handled = new Set<Node>();
      const prune = (name: string) => imports.prune([SDK], name);
      for (const fragment of file.getDescendantsOfKind(SyntaxKind.JsxFragment)) {
        const pair = pairOf(file, fragment);
        const scope = scopeOf(fragment);
        if (!pair || !scope) continue;
        handled.add(pair.dialog);
        moveSheet({ file, ctx, fragment, pair, scope, why, plan, prune });
      }
      for (const dialog of dialogTags(file)) {
        const scope = scopeOf(dialog);
        if (handled.has(dialog) || !scope || examined.includes(scope)) continue;
        if (!rendersWidget(file, scope)) continue;
        plan.held.push({ start: dialog.getStart(), status: "fix", message: GENERIC });
      }
      return plan;
    });
  },
};

export const sheetAbsent: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-sheet-absent", () => {
      const plan = emptyPlan();
      for (const el of widgetTags(file)) {
        for (const spread of openingOf(el).getAttributes().filter(Node.isJsxSpreadAttribute)) {
          const shape = sheetAbsentShape(spread.getExpression());
          if (!shape) continue;
          const cond = shape.cond.getText();
          const value =
            shape.present === "yes"
              ? `${cond} ? ${shape.value} : undefined`
              : `${cond} ? undefined : ${shape.value}`;
          plan.edits.push({
            start: spread.getStart(),
            end: spread.getEnd(),
            text: `sheet={${value}}`,
            status: "done",
          });
        }
      }
      return plan;
    });
  },
};
