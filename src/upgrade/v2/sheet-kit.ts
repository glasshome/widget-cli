import {
  type CallExpression,
  type Identifier,
  type JsxFragment,
  Node,
  type JsxAttribute,
  type ObjectBindingPattern,
  type SourceFile,
  SyntaxKind,
  type VariableStatement,
} from "ts-morph";
import { localReferences } from "./ast";
import { attrValue, type JsxTag, openingOf } from "./jsx-tools";
import { importedCalls, SDK } from "./sdk-kit";
import { lineRange } from "./sdk-syntax";
import type { Edit } from "./solid-edit";
import { type ComponentFn, sheetAbsentShape } from "./widget-kit";

interface HookItem {
  key: string;
  name: Identifier;
}

export interface DialogHook {
  call: CallExpression;
  statement: VariableStatement | undefined;
  pattern: ObjectBindingPattern;
  items: HookItem[];
}

export function dialogHooksIn(file: SourceFile, scope: ComponentFn): DialogHook[] {
  const found: DialogHook[] = [];
  for (const call of importedCalls(file, [SDK], "useWidgetDialog")) {
    if (!scope.containsRange(call.getStart(), call.getEnd())) continue;
    const decl = call.getParent();
    if (!Node.isVariableDeclaration(decl)) continue;
    const pattern = decl.getNameNode();
    if (!Node.isObjectBindingPattern(pattern)) continue;
    const items = pattern.getElements().flatMap((element) => {
      const name = element.getNameNode();
      const key = element.getPropertyNameNode()?.getText() ?? name.getText();
      return Node.isIdentifier(name) ? [{ key, name }] : [];
    });
    found.push({ call, statement: decl.getVariableStatement(), pattern, items });
  }
  return found;
}

export const fragmentKids = (fragment: JsxFragment): Node[] =>
  fragment
    .getJsxChildren()
    .filter((child) => !(Node.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces()));

export type Classified =
  | { ok: true; moved: string[]; dead: Node[]; props: Node | undefined }
  | { ok: false; reason: "tabs" | "other" };

const MOVED = new Set(["sheet", "sheetSize", "empty"]);
const TABS = new Set(["tabs", "headerActions"]);

type SpreadKind = "props" | "moved" | undefined;

/** Whether a spread is the hook's dialogProps, a sheet-absent spread to move, or neither. */
function spreadKind(expr: Node, hooks: readonly DialogHook[]): SpreadKind {
  const bound = Node.isIdentifier(expr)
    ? hooks.some((h) =>
        h.items.some((i) => i.key === "dialogProps" && i.name.getText() === expr.getText()),
      )
    : false;
  if (bound) return "props";
  return sheetAbsentShape(expr) ? "moved" : undefined;
}

/** What a `title` attribute means: dead when it repeats the Head's name or the manifest name, else a tabs reason. */
function titleDead(attr: JsxAttribute, headName: string | undefined, widgetName?: string): boolean {
  const value = attrValue(attr);
  const literal = Node.isStringLiteral(value) ? value.getLiteralText() : undefined;
  return (
    (headName !== undefined && value?.getText() === headName) ||
    (widgetName !== undefined && literal === widgetName)
  );
}

type Attrs = { moved: string[]; dead: Node[] };

/** Sorts one dialog attribute into `moved` or `dead`; the reason it blocks the move, when it does. */
function classifyAttribute(
  attr: JsxAttribute,
  into: Attrs,
  headName: string | undefined,
  widgetName: string | undefined,
): "tabs" | "other" | undefined {
  const name = attr.getNameNode().getText();
  if (MOVED.has(name)) {
    into.moved.push(attr.getText());
  } else if (name === "debugData") {
    const init = attr.getInitializer();
    into.moved.push(init ? `debug=${init.getText()}` : "debug");
  } else if (name === "title") {
    if (!titleDead(attr, headName, widgetName)) return "tabs";
    into.dead.push(attr);
  } else return TABS.has(name) ? "tabs" : "other";
  return undefined;
}

export function classifyDialog(
  dialog: JsxTag,
  hooks: readonly DialogHook[],
  headName: string | undefined,
  widgetName?: string,
): Classified {
  if (Node.isJsxElement(dialog)) return { ok: false, reason: "other" };
  const into: Attrs = { moved: [], dead: [] };
  let props: Node | undefined;
  for (const attr of openingOf(dialog).getAttributes()) {
    if (Node.isJsxSpreadAttribute(attr)) {
      const kind = spreadKind(attr.getExpression(), hooks);
      if (kind === "props") {
        into.dead.push(attr);
        props = attr;
      } else if (kind === "moved") into.moved.push(attr.getText());
      else return { ok: false, reason: "other" };
      continue;
    }
    if (!Node.isJsxAttribute(attr)) return { ok: false, reason: "other" };
    const reason = classifyAttribute(attr, into, headName, widgetName);
    if (reason) return { ok: false, reason };
  }
  return props
    ? { ok: true, moved: into.moved, dead: into.dead, props }
    : { ok: false, reason: "other" };
}

export function movedNames(moved: readonly string[]): string[] {
  return moved.map((text) =>
    text.startsWith("{...") ? "sheet" : (/^[\w]+/.exec(text)?.[0] ?? ""),
  );
}

export function retireHooks(
  hooks: readonly DialogHook[],
  dead: readonly Node[],
  keys: ReadonlySet<string>,
  prune: (name: string) => void,
): Edit[] {
  const edits: Edit[] = [];
  const insideDead = (node: Node) =>
    dead.some((d) => node.getStart() >= d.getStart() && node.getEnd() <= d.getEnd());
  for (const hook of hooks) {
    const live = (item: HookItem) =>
      localReferences(item.name).filter(
        (ref) =>
          ref !== item.name &&
          !ref.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) &&
          !insideDead(ref),
      );
    const gone = hook.items.filter((item) => keys.has(item.key) && live(item).length === 0);
    if (!gone.length) continue;
    const kept = hook.pattern
      .getElements()
      .filter((el) => !gone.some((g) => el.getNameNode() === g.name));
    if (!kept.length) {
      if (hook.statement && hook.statement.getDeclarations().length === 1) {
        edits.push({ ...lineRange(hook.statement), text: "" });
        prune("useWidgetDialog");
      }
    } else {
      edits.push({
        start: hook.pattern.getStart(),
        end: hook.pattern.getEnd(),
        text: `{ ${kept.map((el) => el.getText()).join(", ")} }`,
      });
    }
  }
  return edits;
}
