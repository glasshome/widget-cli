import {
  type CallExpression,
  type FunctionDeclaration,
  type JsxAttribute,
  Node,
  type ObjectLiteralExpression,
  type PropertyAssignment,
  type SourceFile,
  SyntaxKind,
  type VariableStatement,
} from "ts-morph";
import { localReferences } from "./ast";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrRange,
  attrValue,
  type JsxTag,
  propertyKey,
  stringValue,
  tagText,
} from "./jsx-tools";
import { type DialogHook, dialogHooksIn, retireHooks } from "./sheet-kit";
import { importedCalls, localsOf, scopeFunction, SDK } from "./sdk-kit";
import { lineRange, removeProperty } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";
import {
  attrExpression,
  type ComponentFn,
  functionOf,
  partTags,
  unwrapParens,
  widgetTags,
} from "./widget-kit";

const LEFT_OVER =
  "<Widget> takes tap, hold and slide as props. Pass them on <Widget>, and read the pointer from its own hold.";
const SLIDE_PACE =
  "<Widget> paces a slide itself, once per 400 ms and once on release. Pass slide={command}, or onCommit for the final value.";

const DIALOG_LEFT =
  "This hold opens a WidgetDialog that is still on the widget. Move its sheet onto <Widget> (C-widget-sheet), then run the upgrade again.";
const TAP_HOLD_SLIDE = new Set(["tap", "hold", "slide"]);

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

interface Wrapper {
  fn: Node;
  name: string;
  forward: JsxAttribute;
  type: Node | undefined;
}

function propsTypeMember(file: SourceFile, fn: Node): Node | undefined {
  const param =
    Node.isFunctionDeclaration(fn) || Node.isArrowFunction(fn) || Node.isFunctionExpression(fn)
      ? fn.getParameters()[0]
      : undefined;
  let type: Node | undefined = param?.getTypeNode();
  if (type && Node.isTypeReference(type)) {
    const name = type.getTypeName().getText();
    type = file.getInterface(name) ?? file.getTypeAlias(name)?.getTypeNode() ?? undefined;
  }
  const members =
    type && (Node.isTypeLiteral(type) || Node.isInterfaceDeclaration(type))
      ? type.getMembers()
      : [];
  return members.find((m) => Node.isPropertySignature(m) && m.getName() === "gestures");
}

function wrapperAt(file: SourceFile, fn: Node, name: string): Wrapper[] {
  if (!/^[A-Z]/.test(name)) return [];
  const param = (fn as FunctionDeclaration).getParameters()[0]?.getNameNode();
  if (!param || !Node.isIdentifier(param)) return [];
  const found: Wrapper[] = [];
  for (const el of widgetTags(file)) {
    if (!fn.containsRange(el.getStart(), el.getEnd())) continue;
    const attr = attrNamed(el, "gestures");
    if (attr && attrExpression(attr)?.getText() === `${param.getText()}.gestures`) {
      found.push({ fn, name, forward: attr, type: propsTypeMember(file, fn) });
    }
  }
  return found;
}

function wrappers(file: SourceFile): Wrapper[] {
  const candidates = [
    ...file.getFunctions(),
    ...file
      .getVariableDeclarations()
      .map((d) => ({ name: d.getName(), fn: functionOf(file, d.getName()) })),
  ];
  return candidates.flatMap((candidate) => {
    const fn = "fn" in candidate ? candidate.fn : (candidate as FunctionDeclaration);
    const name = "fn" in candidate ? candidate.name : (candidate as FunctionDeclaration).getName();
    return fn && name ? wrapperAt(file, fn, name) : [];
  });
}

export function configObject(call: Node): ObjectLiteralExpression | undefined {
  if (!Node.isCallExpression(call)) return undefined;
  const config = unwrapParens(call.getArguments()[0]);
  const body = config && Node.isArrowFunction(config) ? unwrapParens(config.getBody()) : undefined;
  return body && Node.isObjectLiteralExpression(body) ? body : undefined;
}

interface Translated {
  attrs: string[];
  delay: boolean;
}

const nameOf = (prop: Node): string | undefined =>
  propertyKey(prop) ?? (Node.isShorthandPropertyAssignment(prop) ? prop.getName() : undefined);

const valueTextOf = (prop: Node): string | undefined =>
  Node.isPropertyAssignment(prop)
    ? prop.getInitializer()?.getText()
    : Node.isShorthandPropertyAssignment(prop)
      ? prop.getName()
      : undefined;

/** The `hold` object's action and whether it set a delay, or undefined for a shape the upgrade does not read. */
export function holdParts(
  value: ObjectLiteralExpression,
): { action: string; delay: boolean } | undefined {
  let action: string | undefined;
  let delay = false;
  for (const inner of value.getProperties()) {
    const name = nameOf(inner);
    const text = valueTextOf(inner);
    if (name === "action" && text) action = text;
    else if (name === "delay") delay = true;
    else return undefined;
  }
  return action ? { action, delay } : undefined;
}

interface Piece {
  attr: string | undefined;
  delay: boolean;
}

function translateProp(prop: Node, openers: ReadonlySet<string>): Piece | undefined {
  const key = nameOf(prop);
  if (!key || !TAP_HOLD_SLIDE.has(key)) return undefined;
  const value = Node.isPropertyAssignment(prop)
    ? prop.getInitializer()
    : Node.isShorthandPropertyAssignment(prop)
      ? prop.getNameNode()
      : undefined;
  if (!value) return undefined;
  if (key !== "hold") return { attr: `${key}={${value.getText()}}`, delay: false };
  if (!Node.isObjectLiteralExpression(value)) return undefined;
  const hold = holdParts(value);
  if (!hold) return undefined;
  return {
    attr: openers.has(hold.action) ? undefined : `hold={${hold.action}}`,
    delay: hold.delay,
  };
}

function translate(
  object: ObjectLiteralExpression,
  openers: ReadonlySet<string>,
): Translated | undefined {
  const attrs: string[] = [];
  let delay = false;
  for (const prop of object.getProperties()) {
    const piece = translateProp(prop, openers);
    if (!piece) return undefined;
    if (piece.delay) delay = true;
    if (piece.attr !== undefined) attrs.push(piece.attr);
  }
  return { attrs, delay };
}

const gestureAttr = (ref: Node): JsxAttribute | undefined => {
  const holder = ref.getParent();
  const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  return attr && Node.isJsxAttribute(attr) && attr.getNameNode().getText() === "gestures"
    ? attr
    : undefined;
};

const CLEANUP = (ref: Node): Node | undefined => {
  const access = ref.getParent();
  if (!Node.isPropertyAccessExpression(access) || access.getName() !== "dispose") return undefined;
  const call = access.getParent();
  const statement = Node.isCallExpression(call) ? call.getParent() : undefined;
  return statement &&
    Node.isExpressionStatement(statement) &&
    Node.isCallExpression(call) &&
    call.getExpression().getText() === "onCleanup"
    ? statement
    : undefined;
};

interface GestureRun {
  file: SourceFile;
  plan: Plan;
  imports: PlanImports;
  shells: Map<string, Wrapper>;
  used: Set<Wrapper>;
  handled: Set<Node>;
}

function gestureTarget(
  run: GestureRun,
  attr: JsxAttribute,
): { tag: JsxTag; wrapper?: Wrapper } | undefined {
  const tag = attr.getFirstAncestor(
    (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
  );
  const el = tag?.getParent();
  const owner = Node.isJsxElement(el) ? el : tag;
  if (!owner || !(Node.isJsxElement(owner) || Node.isJsxSelfClosingElement(owner)))
    return undefined;
  if (widgetTags(run.file).includes(owner)) return { tag: owner };
  const wrapper = run.shells.get(tagText(owner));
  return wrapper && wrapper.type ? { tag: owner, wrapper } : undefined;
}

function dialogPropsStillRead(hooks: readonly DialogHook[]): boolean {
  return hooks.some((hook) =>
    hook.items.some(
      (i) =>
        i.key === "dialogProps" &&
        localReferences(i.name).some(
          (r) => r !== i.name && !r.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
        ),
    ),
  );
}

function openerNames(hooks: readonly DialogHook[]): Set<string> {
  return new Set(
    hooks.flatMap((hook) =>
      hook.items.filter((i) => i.key === "openDialog").map((i) => i.name.getText()),
    ),
  );
}

interface HookShape {
  statement: VariableStatement;
  attr: JsxAttribute | undefined;
  cleanups: Node[];
}

function hookShape(call: CallExpression): HookShape | undefined {
  const decl = call.getParent();
  const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
  const statement = Node.isVariableDeclaration(decl) ? decl.getVariableStatement() : undefined;
  if (!name || !Node.isIdentifier(name) || !statement || statement.getDeclarations().length !== 1)
    return undefined;
  const reads = localReferences(name).filter((ref) => ref !== name);
  const attrs = reads.flatMap((ref) => gestureAttr(ref) ?? []);
  const cleanups = reads.flatMap((ref) => CLEANUP(ref) ?? []);
  if (attrs.length !== 1 || attrs.length + cleanups.length !== reads.length) return undefined;
  return { statement, attr: attrs[0], cleanups };
}

interface Retired {
  hooks: readonly DialogHook[];
  openers: ReadonlySet<string>;
  shape: HookShape;
}

function retireGesture(run: GestureRun, attr: JsxAttribute, result: Translated, retired: Retired) {
  const { plan, imports } = run;
  const { hooks, openers, shape } = retired;
  const text = result.attrs.join(" ");
  plan.edits.push({
    ...(text ? { start: attr.getStart(), end: attr.getEnd() } : attrRange(attr)),
    text,
    status: result.delay ? "check" : "done",
    ...(result.delay ? { message: ruleWhy("C-widget-gestures") } : {}),
  });
  plan.edits.push({ ...lineRange(shape.statement), text: "" });
  for (const cleanup of shape.cleanups) plan.edits.push({ ...lineRange(cleanup), text: "" });
  imports.prune([SDK], "useWidgetGestures");
  const opensStill = [...openers].some((n) => new RegExp(`\\b${n}\\b`).test(text));
  plan.edits.push(
    ...retireHooks(hooks, [shape.statement], new Set(opensStill ? [] : ["openDialog"]), (n) =>
      imports.prune([SDK], n),
    ),
  );
  if (shape.cleanups.length) imports.prune(["solid-js"], "onCleanup");
}

function gestureHook(run: GestureRun, call: CallExpression): void {
  const shape = hookShape(call);
  if (!shape) return;
  const { attr } = shape;
  const target = attr ? gestureTarget(run, attr) : undefined;
  const object = configObject(call);
  const scope = scopeFunction(call);
  const hooks =
    scope && Node.isFunctionLikeDeclaration(scope)
      ? dialogHooksIn(run.file, scope as ComponentFn)
      : [];
  const openers = openerNames(hooks);
  const opensDialog = object
    ? translate(object, openers)?.attrs.length !== translate(object, new Set())?.attrs.length
    : false;
  if (dialogPropsStillRead(hooks) && opensDialog) {
    run.plan.held.push({ start: call.getStart(), status: "fix", message: DIALOG_LEFT });
    return;
  }
  const result = object ? translate(object, openers) : undefined;
  if (!attr || !target || !result) return;
  if (["tap", "hold", "slide"].some((n) => attrNamed(target.tag, n))) return;
  run.handled.add(attr);
  if (target.wrapper) run.used.add(target.wrapper);
  retireGesture(run, attr, result, { hooks, openers, shape });
}

function forwardShells(run: GestureRun): void {
  for (const shell of run.used) {
    if (!shell.type) continue;
    run.plan.edits.push({
      start: shell.forward.getStart(),
      end: shell.forward.getEnd(),
      text: "tap={props.tap} hold={props.hold} slide={props.slide}",
    });
    run.plan.edits.push(shellType(shell));
  }
}

function leftOverGestures(run: GestureRun, shells: readonly Wrapper[]): void {
  const sites = [...widgetTags(run.file), ...shells.flatMap((s) => callSites(run.file, s.name))];
  for (const el of sites) {
    const attr = attrNamed(el, "gestures");
    if (!attr || run.handled.has(attr) || shells.some((s) => s.forward === attr && run.used.has(s)))
      continue;
    run.plan.held.push({ start: attr.getStart(), status: "fix", message: LEFT_OVER });
  }
}

export const widgetGestures: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-gestures", (_file, imports) => {
      const plan = emptyPlan();
      const shells = wrappers(file);
      const run: GestureRun = {
        file,
        plan,
        imports,
        shells: new Map(shells.map((w) => [w.name, w])),
        used: new Set<Wrapper>(),
        handled: new Set<Node>(),
      };
      for (const call of importedCalls(file, [SDK], "useWidgetGestures")) {
        gestureHook(run, call);
      }
      forwardShells(run);
      leftOverGestures(run, shells);
      return plan;
    });
  },
};

function callSites(file: SourceFile, name: string): JsxTag[] {
  return [
    ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].filter((el) => tagText(el) === name);
}

function shellType(shell: Wrapper): Edit {
  const member = shell.type as Node;
  const members = ["tap", "hold", "slide"].map(
    (key) => `${key}?: Parameters<typeof Widget>[0]["${key}"];`,
  );
  const text = member.getSourceFile().getFullText();
  const lineStart = text.lastIndexOf("\n", member.getStart() - 1) + 1;
  const before = text.slice(lineStart, member.getStart());
  const sep = /^[ \t]*$/.test(before) ? `\n${before}` : " ";
  return { start: member.getStart(), end: member.getEnd(), text: members.join(sep) };
}

const UNPAIRED =
  "<Widget> draws the slide's fill itself from its slide prop, so this Widget.SliderFill would draw a second one. Pass the slide on the <Widget> around it, or delete the fill.";

interface FillRun {
  file: SourceFile;
  plan: Plan;
  fills: JsxTag[];
  widgets: JsxTag[];
  removed: Set<JsxTag>;
}

function fillOwner(run: FillRun, fill: JsxTag) {
  return fill.getFirstAncestor(
    (a) => (Node.isJsxElement(a) || Node.isJsxSelfClosingElement(a)) && run.widgets.includes(a),
  );
}

function pairedFills(run: FillRun, el: JsxTag, object: ObjectLiteralExpression): JsxTag[] {
  const valueProp = object.getProperty("value");
  const value =
    valueProp && Node.isPropertyAssignment(valueProp) ? valueProp.getInitializer() : undefined;
  return run.fills
    .filter((f) => fillOwner(run, f) === el)
    .filter((fill) => {
      const attr = attrNamed(fill, "value");
      return !!attr && !!value && attrValue(attr)?.getText() === value.getText();
    });
}

function widgetFill(run: FillRun, el: JsxTag): void {
  const slide = attrNamed(el, "slide");
  const object = slide ? unwrapParens(attrExpression(slide)) : undefined;
  if (!slide || !object || !Node.isObjectLiteralExpression(object)) return;
  const inside = run.fills.filter((f) => fillOwner(run, f) === el);
  const paired = pairedFills(run, el, object);
  if (paired.length === 1 && paired[0]) {
    const fill = paired[0];
    run.removed.add(fill);
    run.plan.edits.push({ ...lineRange(fill), text: "", status: "done" });
    const klass = attrNamed(el, "class");
    if (klass && durationOnly(klass)) run.plan.edits.push({ ...attrRange(klass), text: "" });
  } else if (!inside.length && !attrNamed(el, "slideFill")) {
    run.plan.held.push({
      start: slide.getStart(),
      status: "fix",
      message: ruleWhy("C-slide-fill"),
    });
  }
}

export const slideFill: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-slide-fill", () => {
      const plan = emptyPlan();
      const run: FillRun = {
        file,
        plan,
        fills: [...partTags(file, "SliderFill"), ...flatFills(file)],
        widgets: widgetTags(file),
        removed: new Set<JsxTag>(),
      };
      for (const el of run.widgets) widgetFill(run, el);
      const ownFill = (fill: JsxTag) => {
        const widget = fillOwner(run, fill);
        const off = widget && attrNamed(widget as JsxTag, "slideFill");
        return !!off && attrExpression(off)?.getText() === "false";
      };
      for (const fill of run.fills) {
        if (!run.removed.has(fill) && !ownFill(fill)) {
          plan.held.push({ start: fill.getStart(), status: "fix", message: UNPAIRED });
        }
      }
      return plan;
    });
  },
};

const flatFills = (file: SourceFile): JsxTag[] => {
  const names = localsOf(file, [SDK], "WidgetSliderFill");
  return [
    ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].filter((el) => names.includes(tagText(el)));
};

function durationOnly(klass: JsxAttribute): boolean {
  const literal = stringValue(klass);
  if (literal !== undefined) return literal.trim() === "duration-0";
  const expr = attrExpression(klass);
  if (!expr || !Node.isConditionalExpression(expr)) return false;
  const branches = [expr.getWhenTrue(), expr.getWhenFalse()];
  const word = (node: Node) =>
    Node.isStringLiteral(node)
      ? node.getLiteralText().trim()
      : node.getText() === "undefined"
        ? ""
        : null;
  const words = branches.map(word);
  return words.includes("duration-0") && words.includes("");
}

function slideObjects(file: SourceFile): ObjectLiteralExpression[] {
  const objects: ObjectLiteralExpression[] = [];
  for (const el of widgetTags(file)) {
    const slide = attrNamed(el, "slide");
    const object = slide ? unwrapParens(attrExpression(slide)) : undefined;
    if (object && Node.isObjectLiteralExpression(object)) objects.push(object);
  }
  for (const call of importedCalls(file, [SDK], "useWidgetGestures")) {
    const slide = configObject(call)?.getProperty("slide");
    const object = slide && Node.isPropertyAssignment(slide) ? slide.getInitializer() : undefined;
    if (object && Node.isObjectLiteralExpression(object)) objects.push(object);
  }
  return objects;
}

function pacedByTimer(file: SourceFile, prop: PropertyAssignment): boolean {
  const handler = prop.getInitializer();
  const fn = handler && (Node.isIdentifier(handler) ? functionOf(file, handler) : handler);
  return !!fn
    ?.getDescendantsOfKind(SyntaxKind.CallExpression)
    .some((c) => c.getExpression().getText() === "setTimeout");
}

export const slidePace: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-slide-pace", () => {
      const plan = emptyPlan();
      for (const object of slideObjects(file)) {
        for (const prop of object.getProperties()) {
          const key = propertyKey(prop);
          if (key === "activationDelay") {
            plan.edits.push({ ...removeProperty(object, prop), text: "", status: "done" });
          } else if (key === "onChange" && Node.isPropertyAssignment(prop)) {
            if (pacedByTimer(file, prop)) {
              plan.held.push({ start: prop.getStart(), status: "fix", message: SLIDE_PACE });
            }
          }
        }
      }
      return plan;
    });
  },
};
