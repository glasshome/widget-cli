import {
  type FunctionDeclaration,
  type JsxAttribute,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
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
import { dialogHooksIn, retireHooks } from "./sheet-kit";
import { importedCalls, localsOf, scopeFunction, SDK } from "./sdk-kit";
import { lineRange, removeProperty } from "./sdk-syntax";
import { type Edit, rewriteFile } from "./solid-edit";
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

function wrappers(file: SourceFile): Wrapper[] {
  const found: Wrapper[] = [];
  const candidates = [
    ...file.getFunctions(),
    ...file
      .getVariableDeclarations()
      .map((d) => ({ name: d.getName(), fn: functionOf(file, d.getName()) })),
  ];
  for (const candidate of candidates) {
    const fn = "fn" in candidate ? candidate.fn : (candidate as FunctionDeclaration);
    const name = "fn" in candidate ? candidate.name : (candidate as FunctionDeclaration).getName();
    if (!fn || !name || !/^[A-Z]/.test(name)) continue;
    const param = fn.getParameters()[0]?.getNameNode();
    if (!param || !Node.isIdentifier(param)) continue;
    for (const el of widgetTags(file)) {
      if (!fn.containsRange(el.getStart(), el.getEnd())) continue;
      const attr = attrNamed(el, "gestures");
      if (attr && attrExpression(attr)?.getText() === `${param.getText()}.gestures`) {
        found.push({ fn, name, forward: attr, type: propsTypeMember(file, fn) });
      }
    }
  }
  return found;
}

function configObject(call: Node): ObjectLiteralExpression | undefined {
  if (!Node.isCallExpression(call)) return undefined;
  const config = unwrapParens(call.getArguments()[0]);
  const body = config && Node.isArrowFunction(config) ? unwrapParens(config.getBody()) : undefined;
  return body && Node.isObjectLiteralExpression(body) ? body : undefined;
}

interface Translated {
  attrs: string[];
  delay: boolean;
}

function translate(
  object: ObjectLiteralExpression,
  openers: ReadonlySet<string>,
): Translated | undefined {
  const attrs: string[] = [];
  let delay = false;
  for (const prop of object.getProperties()) {
    const key =
      propertyKey(prop) ?? (Node.isShorthandPropertyAssignment(prop) ? prop.getName() : undefined);
    if (!key || !TAP_HOLD_SLIDE.has(key)) return undefined;
    const value = Node.isPropertyAssignment(prop)
      ? prop.getInitializer()
      : Node.isShorthandPropertyAssignment(prop)
        ? prop.getNameNode()
        : undefined;
    if (!value) return undefined;
    if (key !== "hold") {
      attrs.push(`${key}={${value.getText()}}`);
      continue;
    }
    if (!Node.isObjectLiteralExpression(value)) return undefined;
    let action: string | undefined;
    for (const inner of value.getProperties()) {
      const name =
        propertyKey(inner) ??
        (Node.isShorthandPropertyAssignment(inner) ? inner.getName() : undefined);
      const text = Node.isPropertyAssignment(inner)
        ? inner.getInitializer()?.getText()
        : Node.isShorthandPropertyAssignment(inner)
          ? inner.getName()
          : undefined;
      if (name === "action" && text) action = text;
      else if (name === "delay") delay = true;
      else return undefined;
    }
    if (!action) return undefined;
    if (!openers.has(action)) attrs.push(`hold={${action}}`);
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

export const widgetGestures: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-gestures", (_file, imports) => {
      const plan = emptyPlan();
      const why = ruleWhy("C-widget-gestures");
      const shells = wrappers(file);
      const shellNames = new Map(shells.map((w) => [w.name, w]));
      const used = new Set<Wrapper>();
      const handled = new Set<Node>();
      const targetOf = (attr: JsxAttribute): { tag: JsxTag; wrapper?: Wrapper } | undefined => {
        const tag = attr.getFirstAncestor(
          (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
        );
        const el = tag?.getParent();
        const owner = Node.isJsxElement(el) ? el : tag;
        if (!owner || !(Node.isJsxElement(owner) || Node.isJsxSelfClosingElement(owner)))
          return undefined;
        const name = tagText(owner);
        if (widgetTags(file).includes(owner)) return { tag: owner };
        const wrapper = shellNames.get(name);
        return wrapper && wrapper.type ? { tag: owner, wrapper } : undefined;
      };
      for (const call of importedCalls(file, [SDK], "useWidgetGestures")) {
        const decl = call.getParent();
        const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
        const statement = Node.isVariableDeclaration(decl)
          ? decl.getVariableStatement()
          : undefined;
        if (
          !name ||
          !Node.isIdentifier(name) ||
          !statement ||
          statement.getDeclarations().length !== 1
        )
          continue;
        const reads = localReferences(name).filter((ref) => ref !== name);
        const attrs = reads.flatMap((ref) => gestureAttr(ref) ?? []);
        const cleanups = reads.flatMap((ref) => CLEANUP(ref) ?? []);
        if (attrs.length !== 1 || attrs.length + cleanups.length !== reads.length) continue;
        const [attr] = attrs;
        const target = attr ? targetOf(attr) : undefined;
        const object = configObject(call);
        const scope = scopeFunction(call);
        const hooks =
          scope && Node.isFunctionLikeDeclaration(scope)
            ? dialogHooksIn(file, scope as ComponentFn)
            : [];
        const openers = new Set(
          hooks.flatMap((hook) =>
            hook.items.filter((i) => i.key === "openDialog").map((i) => i.name.getText()),
          ),
        );
        const dialogLeft = hooks.some((hook) =>
          hook.items.some(
            (i) =>
              i.key === "dialogProps" &&
              localReferences(i.name).some(
                (r) => r !== i.name && !r.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
              ),
          ),
        );
        const opensDialog = object
          ? translate(object, openers)?.attrs.length !== translate(object, new Set())?.attrs.length
          : false;
        if (dialogLeft && opensDialog) {
          plan.held.push({ start: call.getStart(), status: "fix", message: DIALOG_LEFT });
          continue;
        }
        const result = object ? translate(object, openers) : undefined;
        if (!attr || !target || !result) continue;
        if (["tap", "hold", "slide"].some((n) => attrNamed(target.tag, n))) continue;
        handled.add(attr);
        if (target.wrapper) used.add(target.wrapper);
        const text = result.attrs.join(" ");
        plan.edits.push({
          ...(text ? { start: attr.getStart(), end: attr.getEnd() } : attrRange(attr)),
          text,
          status: result.delay ? "check" : "done",
          ...(result.delay ? { message: why } : {}),
        });
        plan.edits.push({ ...lineRange(statement), text: "" });
        for (const cleanup of cleanups) plan.edits.push({ ...lineRange(cleanup), text: "" });
        imports.prune([SDK], "useWidgetGestures");
        const opensStill = [...openers].some((n) => new RegExp(`\\b${n}\\b`).test(text));
        plan.edits.push(
          ...retireHooks(hooks, [statement], new Set(opensStill ? [] : ["openDialog"]), (n) =>
            imports.prune([SDK], n),
          ),
        );
        if (cleanups.length) imports.prune(["solid-js"], "onCleanup");
      }
      for (const shell of used) {
        if (!shell.type) continue;
        plan.edits.push({
          start: shell.forward.getStart(),
          end: shell.forward.getEnd(),
          text: "tap={props.tap} hold={props.hold} slide={props.slide}",
        });
        plan.edits.push(shellType(shell));
      }
      for (const el of [...widgetTags(file), ...shells.flatMap((s) => callSites(file, s.name))]) {
        const attr = attrNamed(el, "gestures");
        if (!attr || handled.has(attr) || shells.some((s) => s.forward === attr && used.has(s)))
          continue;
        plan.held.push({ start: attr.getStart(), status: "fix", message: LEFT_OVER });
      }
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

export const slideFill: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-slide-fill", () => {
      const plan = emptyPlan();
      const fills = [...partTags(file, "SliderFill"), ...flatFills(file)];
      const widgets = widgetTags(file);
      const owner = (fill: JsxTag) =>
        fill.getFirstAncestor(
          (a) => (Node.isJsxElement(a) || Node.isJsxSelfClosingElement(a)) && widgets.includes(a),
        );
      const removed = new Set<JsxTag>();
      for (const el of widgets) {
        const slide = attrNamed(el, "slide");
        const object = slide ? unwrapParens(attrExpression(slide)) : undefined;
        if (!slide || !object || !Node.isObjectLiteralExpression(object)) continue;
        const valueProp = object.getProperty("value");
        const value =
          valueProp && Node.isPropertyAssignment(valueProp)
            ? valueProp.getInitializer()
            : undefined;
        const inside = fills.filter((f) => owner(f) === el);
        const paired = inside.filter((fill) => {
          const attr = attrNamed(fill, "value");
          return !!attr && !!value && attrValue(attr)?.getText() === value.getText();
        });
        if (paired.length === 1 && paired[0]) {
          const fill = paired[0];
          removed.add(fill);
          plan.edits.push({ ...lineRange(fill), text: "", status: "done" });
          const klass = attrNamed(el, "class");
          if (klass && durationOnly(klass)) plan.edits.push({ ...attrRange(klass), text: "" });
        } else if (!inside.length && !attrNamed(el, "slideFill")) {
          plan.held.push({
            start: slide.getStart(),
            status: "fix",
            message: ruleWhy("C-slide-fill"),
          });
        }
      }
      const ownFill = (fill: JsxTag) => {
        const widget = owner(fill);
        const off = widget && attrNamed(widget as JsxTag, "slideFill");
        return !!off && attrExpression(off)?.getText() === "false";
      };
      for (const fill of fills) {
        if (!removed.has(fill) && !ownFill(fill)) {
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

export const slidePace: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-slide-pace", () => {
      const plan = emptyPlan();
      const objects: ObjectLiteralExpression[] = [];
      for (const el of widgetTags(file)) {
        const slide = attrNamed(el, "slide");
        const object = slide ? unwrapParens(attrExpression(slide)) : undefined;
        if (object && Node.isObjectLiteralExpression(object)) objects.push(object);
      }
      for (const call of importedCalls(file, [SDK], "useWidgetGestures")) {
        const config = configObject(call);
        const slide = config?.getProperty("slide");
        const object =
          slide && Node.isPropertyAssignment(slide) ? slide.getInitializer() : undefined;
        if (object && Node.isObjectLiteralExpression(object)) objects.push(object);
      }
      for (const object of objects) {
        for (const prop of object.getProperties()) {
          const key = propertyKey(prop);
          if (key === "activationDelay") {
            plan.edits.push({ ...removeProperty(object, prop), text: "", status: "done" });
          } else if (key === "onChange" && Node.isPropertyAssignment(prop)) {
            const handler = prop.getInitializer();
            const fn =
              handler && (Node.isIdentifier(handler) ? functionOf(file, handler) : handler);
            const timed = fn
              ?.getDescendantsOfKind(SyntaxKind.CallExpression)
              .some((c) => c.getExpression().getText() === "setTimeout");
            if (timed)
              plan.held.push({ start: prop.getStart(), status: "fix", message: SLIDE_PACE });
          }
        }
      }
      return plan;
    });
  },
};
