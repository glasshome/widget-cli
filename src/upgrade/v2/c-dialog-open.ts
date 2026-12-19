import { type CallExpression, type Identifier, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { localReferences } from "./ast";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import { allTags, attrNamed, attrValue, propertyKey, tagText } from "./jsx-tools";
import { Hoister, importedCalls, localsOf, scopeFunction, SDK, WIDGET } from "./sdk-kit";
import { lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Held, type Plan, rewriteFile } from "./solid-edit";

const PRESS_ATTR = /^on(Click|Pointer[A-Za-z]*)$/;
const DIALOG_STATE = new Set([
  "showDialog",
  "setShowDialog",
  "openDialog",
  "closeDialog",
  "activeTab",
  "setActiveTab",
]);

function isPressAttr(attr: Node | undefined): boolean {
  if (!attr || !Node.isJsxAttribute(attr)) return false;
  const name = attr.getNameNode().getText();
  if (PRESS_ATTR.test(name)) return true;
  if (name !== "run") return false;
  const tag = attr.getFirstAncestor(
    (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
  );
  const text =
    tag && (Node.isJsxOpeningElement(tag) || Node.isJsxSelfClosingElement(tag))
      ? tag.getTagNameNode().getText()
      : "";
  return text.endsWith(".Action");
}

function pressSlot(node: Node): boolean {
  const parent = node.getParent();
  if (Node.isJsxExpression(parent)) return isPressAttr(parent.getParent());
  const key = propertyKey(parent);
  return key === "tap" || key === "hold" || key === "action";
}

function functionOf(node: Node): Node | undefined {
  return node.getFirstAncestor(
    (a) =>
      Node.isArrowFunction(a) ||
      Node.isFunctionExpression(a) ||
      Node.isFunctionDeclaration(a) ||
      Node.isMethodDeclaration(a),
  );
}

function inPress(node: Node, seen: Set<Node> = new Set()): boolean {
  const fn = functionOf(node);
  if (!fn || seen.has(fn)) return false;
  seen.add(fn);
  if (pressSlot(fn)) return true;
  const parent = fn.getParent();
  const name = Node.isFunctionDeclaration(fn)
    ? fn.getNameNode()
    : Node.isVariableDeclaration(parent)
      ? parent.getNameNode()
      : undefined;
  if (!name || !Node.isIdentifier(name)) return false;
  const refs = localReferences(name).filter(
    (ref) => ref !== name && !ref.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
  );
  return refs.length > 0 && refs.every((ref) => pressSlot(ref) || inPress(ref, seen));
}

function afterAwait(call: Node): boolean {
  const fn = functionOf(call);
  if (!fn) return false;
  return fn
    .getDescendantsOfKind(SyntaxKind.AwaitExpression)
    .some((a) => a.getEnd() <= call.getStart() && functionOf(a) === fn);
}

function insideHold(node: Node): boolean {
  return node.getAncestors().some((a) => propertyKey(a) === "hold");
}

function plainSheet(file: SourceFile, call: Node): boolean {
  const scope = scopeFunction(call) ?? file;
  const shells = [...localsOf(file, [SDK], "Widget"), ...localsOf(file, [SDK], "WidgetDialog")];
  return allTags(file).some((el) => {
    if (!shells.includes(tagText(el)) || !scope.containsRange(el.getPos(), el.getEnd())) {
      return false;
    }
    const attr = attrNamed(el, "sheet");
    const value = attr ? attrValue(attr) : undefined;
    return value !== undefined && (Node.isArrowFunction(value) || Node.isFunctionExpression(value));
  });
}

const NO_SHEET =
  "This widget has no sheet, so openSheet opens nothing. The SDK empty state opens settings on a tap or a hold.";
const OUTSIDE_PRESS =
  "openSheet opens only while a press inside the widget is handled; this call runs outside one and opens nothing.";
const NO_SETTINGS =
  "useWidget has no call that opens settings. The SDK empty state opens them on a tap or a hold.";
const NO_STATE = "useWidget does not report whether the sheet is open. Keep your own signal.";
const IN_HOLD =
  "A hold gesture cannot open the sheet in SDK 2: openSheet opens only from a press. Move the open to a tap or an onClick.";
const NO_TABS = "The sheet has no tabs to switch.";
const NO_NAME =
  "useWidget has no such call: use widget.openSheet() or widget.closeSheet() from a press.";

interface DialogBinding {
  key: string;
  element: Node;
  name: Identifier;
}

function bindingsOf(file: SourceFile) {
  const found: { call: CallExpression; pattern: Node; items: DialogBinding[] }[] = [];
  for (const call of importedCalls(file, [SDK], "useWidgetDialog")) {
    const decl = call.getParent();
    if (!Node.isVariableDeclaration(decl)) continue;
    const pattern = decl.getNameNode();
    if (!Node.isObjectBindingPattern(pattern)) continue;
    const items = pattern.getElements().flatMap((element) => {
      const name = element.getNameNode();
      const key = element.getPropertyNameNode()?.getText() ?? name.getText();
      return Node.isIdentifier(name) ? [{ key, element, name }] : [];
    });
    found.push({ call, pattern, items });
  }
  return found;
}

function referencesOf(item: DialogBinding): Identifier[] {
  return localReferences(item.name).filter(
    (ref): ref is Identifier =>
      Node.isIdentifier(ref) &&
      ref !== item.name &&
      !ref.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
  );
}

interface OpenSite {
  file: SourceFile;
  plan: Plan;
  hoister: Hoister;
  names: ReadonlyMap<string, string>;
}

type Intent = { skip: true } | { hold: string } | { open: string | undefined; close: boolean };

function hold(site: OpenSite, node: Node, message: string): void {
  site.plan.held.push({ start: node.getStart(), status: "fix", message } satisfies Held);
}

function change(site: OpenSite, node: Node, text: string, extra: Partial<Edit> = {}): void {
  site.plan.edits.push({
    start: node.getStart(),
    end: node.getEnd(),
    text: wrapped(node, text),
    status: "done",
    ...extra,
  });
}

function setterIntent(args: readonly Node[], site: OpenSite): Intent {
  const [arg] = args;
  if (args.length !== 1 || !arg) return { skip: true };
  const text = arg.getText();
  if (text === "false") return { open: undefined, close: true };
  if (text === "true") return { open: "open", close: false };
  const readsState = arg
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some((id) => site.names.has(id.getText()));
  return readsState ? { hold: NO_STATE } : { open: text, close: false };
}

function intentOf(key: string, args: readonly Node[], site: OpenSite): Intent {
  if (key === "showDialog" || key === "activeTab") return { hold: NO_STATE };
  if (key === "setActiveTab") return { hold: NO_TABS };
  if (key === "closeDialog") return { open: undefined, close: true };
  if (key === "openDialog")
    return args.length ? { hold: NO_SETTINGS } : { open: "open", close: false };
  return setterIntent(args, site);
}

function applyIntent(site: OpenSite, call: CallExpression, intent: Intent): void {
  if ("skip" in intent) return;
  if ("hold" in intent) return hold(site, call, intent.hold);
  if (intent.close) {
    const widget = site.hoister.bind(call, WIDGET);
    if (widget === undefined) hold(site, call, NO_NAME);
    else change(site, call, `${widget}.closeSheet()`);
    return;
  }
  if (insideHold(call)) return hold(site, call, IN_HOLD);
  if (!inPress(call) || afterAwait(call)) return hold(site, call, OUTSIDE_PRESS);
  const widget = site.hoister.bind(call, WIDGET);
  if (widget === undefined || intent.open === undefined) return hold(site, call, NO_NAME);
  const text =
    intent.open === "open"
      ? `${widget}.openSheet()`
      : `${intent.open} ? ${widget}.openSheet() : ${widget}.closeSheet()`;
  const sheet = plainSheet(site.file, call);
  change(site, call, text, sheet ? {} : { status: "check", message: NO_SHEET });
}

function stateReference(site: OpenSite, item: DialogBinding, ref: Identifier): void {
  const call = ref.getParent();
  if (!Node.isCallExpression(call) || call.getExpression() !== ref) {
    const opens = item.key === "openDialog" || item.key === "setShowDialog";
    hold(site, ref, opens && insideHold(ref) ? IN_HOLD : NO_NAME);
    return;
  }
  applyIntent(site, call, intentOf(item.key, call.getArguments(), site));
}

function bindingItem(site: OpenSite, item: DialogBinding): void {
  if (item.key === "dialogProps") {
    for (const ref of referencesOf(item)) {
      if (Node.isPropertyAccessExpression(ref.getParent())) hold(site, ref, NO_STATE);
    }
    return;
  }
  if (!DIALOG_STATE.has(item.key)) return;
  for (const ref of referencesOf(item)) stateReference(site, item, ref);
}

export const dialogOpen: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-open", (_file, imports) => {
      const plan = emptyPlan();
      const hoister = new Hoister(file, imports);
      const names = new Map<string, string>();
      for (const group of bindingsOf(file)) {
        for (const item of group.items) names.set(item.name.getText(), item.key);
      }
      const site: OpenSite = { file, plan, hoister, names };
      for (const group of bindingsOf(file)) {
        for (const item of group.items) bindingItem(site, item);
      }
      plan.edits.push(...hoister.edits());
      plan.edits.push(...unusedState(file, imports));
      return plan;
    });
  },
};

function unusedState(file: SourceFile, imports: { prune(m: readonly string[], n: string): void }) {
  const edits: Edit[] = [];
  for (const group of bindingsOf(file)) {
    const dead = group.items.filter(
      (item) => DIALOG_STATE.has(item.key) && referencesOf(item).length === 0,
    );
    if (!dead.length) continue;
    const kept = group.pattern
      .getChildrenOfKind(SyntaxKind.BindingElement)
      .filter((el) => !dead.some((d) => d.element === el));
    const statement = group.call.getFirstAncestorByKind(SyntaxKind.VariableStatement);
    if (!kept.length && statement?.getDeclarations().length === 1) {
      const { start, end } = lineRange(statement);
      edits.push({ start, end, text: "" });
      imports.prune([SDK], "useWidgetDialog");
    } else if (kept.length) {
      edits.push({
        start: group.pattern.getStart(),
        end: group.pattern.getEnd(),
        text: `{ ${kept.map((el) => el.getText()).join(", ")} }`,
      });
    }
  }
  return edits;
}
