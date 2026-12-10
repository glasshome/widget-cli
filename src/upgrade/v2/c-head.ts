import {
  type JsxAttribute,
  type JsxElement,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
} from "ts-morph";
import { emptyPlan, dialogTags } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import { chainKinds, firstEntity, isTag, sameActive, valueText } from "./head-kit";
import {
  attrNamed,
  attrRange,
  attrsOf,
  hasSpread,
  type JsxTag,
  meaningfulChildren,
  stringValue,
  tagText,
  tagsNamed,
} from "./jsx-tools";
import { localsOf, SDK } from "./sdk-kit";
import { lineRange } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { asOperand, ruleWhy } from "./solid-kit";
import {
  attrExpression,
  columnOf,
  dropAttrs,
  insertAt,
  partTags,
  reindent,
  widgetNameOf,
  widgetTags,
} from "./widget-kit";

const flat = (file: SourceFile, name: string): JsxTag[] =>
  tagsNamed(file, localsOf(file, [SDK], name));
const parts = (file: SourceFile, part: string): JsxTag[] => [
  ...partTags(file, part),
  ...flat(file, `Widget${part}`),
];
const inside = (node: Node, outer: Node) =>
  node.getStart() >= outer.getStart() && node.getEnd() <= outer.getEnd();

function toneEdits(el: JsxTag, plan: Plan): void {
  const color = attrNamed(el, "color");
  const accent = attrNamed(el, "accent");
  const tone = attrNamed(el, "tone");
  const colorTo = attrNamed(el, "colorTo");
  if (colorTo && !attrNamed(el, "toneTo")) {
    const name = colorTo.getNameNode();
    plan.edits.push({ start: name.getStart(), end: name.getEnd(), text: "toneTo", status: "done" });
  }
  const source = color ?? accent;
  if (!source) return;
  if (color && accent) {
    plan.held.push({ start: source.getStart(), status: "fix", message: ruleWhy("C-tone") });
    return;
  }
  if (!tone) {
    const name = source.getNameNode();
    plan.edits.push({ start: name.getStart(), end: name.getEnd(), text: "tone", status: "done" });
    return;
  }
  const value = attrExpression(source);
  const base = attrExpression(tone);
  if (!value || !base) return;
  const text = Node.isStringLiteral(value)
    ? `tone=${source.getInitializer()?.getText() ?? ""}`
    : `tone={${asOperand(value)} ?? ${asOperand(base)}}`;
  plan.edits.push({ start: tone.getStart(), end: tone.getEnd(), text, status: "done" });
  plan.edits.push({ ...attrRange(source), text: "" });
}

export const toneRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-tone", () => {
      const plan = emptyPlan();
      for (const el of widgetTags(file)) toneEdits(el, plan);
      return plan;
    });
  },
};

const present = (attr: JsxAttribute | undefined, keep: unknown): JsxAttribute[] =>
  attr && keep ? [attr] : [];

function headFactEdits(
  head: JsxTag,
  facts: {
    name: string | undefined;
    icon: string | undefined;
    info: ReturnType<typeof firstEntity>;
  },
  why: string,
): Edit[] {
  const nameAttr = attrNamed(head, "name");
  const expr = attrExpression(nameAttr);
  const iconAttr = attrNamed(head, "icon");
  const count = attrNamed(head, "count");
  const { info, icon } = facts;
  const quiet = [
    ...present(iconAttr, iconAttr && icon !== undefined && stringValue(iconAttr) === icon),
    ...present(count, count && info && valueText(count) === `props.config.${info.field}.length`),
  ];
  const loud = [
    ...present(nameAttr, nameAttr && expr && chainKinds(expr, facts.name)),
    ...present(attrNamed(head, "homeName"), true),
  ];
  return dropAttrs(
    head,
    [...loud, ...quiet],
    loud.length ? { status: "check", message: why } : { status: "done" },
  );
}

export const headFacts: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-head-facts", () => {
      const plan = emptyPlan();
      const why = ruleWhy("C-head-facts");
      const rel = file.getFilePath().split("/src/")[1]?.split("/")[0];
      const facts = {
        name: widgetNameOf(ctx, file),
        icon: rel && ctx.widgets.includes(rel) ? ctx.manifestIcon(rel) : undefined,
        info: firstEntity(file),
      };
      for (const head of parts(file, "Head")) plan.edits.push(...headFactEdits(head, facts, why));
      return plan;
    });
  },
};

const siblingsOf = (node: Node): Node[] => {
  const parent = node.getParent();
  if (Node.isJsxElement(parent)) return meaningfulChildren(parent);
  if (Node.isJsxFragment(parent)) {
    return parent
      .getJsxChildren()
      .filter((child) => !(Node.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces()));
  }
  return [];
};

function glyphEdits(glyph: JsxTag, heads: readonly JsxTag[], plan: Plan, message: string): void {
  const head = siblingsOf(glyph).filter((kid): kid is JsxTag => isTag(kid) && heads.includes(kid));
  const attrs = attrsOf(glyph);
  const own = attrNamed(glyph, "icon");
  const [only] = head;
  if (
    head.length !== 1 ||
    !only ||
    hasSpread(glyph) ||
    attrs.length > (own ? 1 : 0) ||
    attrNamed(only, "glyph")
  ) {
    plan.held.push({ start: glyph.getStart(), status: "fix", message });
    return;
  }
  const headIcon = valueText(attrNamed(only, "icon"));
  const glyphIcon = valueText(own);
  plan.edits.push({ ...lineRange(glyph), text: "", status: "done" });
  if (own && glyphIcon !== headIcon) {
    const pos = insertAt(only);
    plan.edits.push({
      start: pos,
      end: pos,
      text: ` glyph=${own.getInitializer()?.getText() ?? ""}`,
    });
  }
}

export const glyphRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-glyph", (_f, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-glyph");
      const heads = parts(file, "Head");
      for (const glyph of parts(file, "Glyph")) glyphEdits(glyph, heads, plan, message);
      if (plan.edits.length) imports.prune([SDK], "WidgetGlyph");
      return plan;
    });
  },
};

const ACTIVE_NONE =
  "Widget takes no active. The Head reads it from the first entity; pass active on Widget.Head to say otherwise.";

type EntityInfo = ReturnType<typeof firstEntity>;

function headActive(file: SourceFile, head: JsxTag, info: EntityInfo, plan: Plan): void {
  const attr = attrNamed(head, "active");
  const expr = attrExpression(attr);
  const verdict = info && expr ? sameActive(file, expr, info) : undefined;
  if (!attr || !verdict) return;
  const how =
    verdict === "open"
      ? { status: "check" as const, message: ruleWhy("C-active") }
      : { status: "done" as const };
  plan.edits.push(...dropAttrs(head, [attr], how));
}

function widgetActive(file: SourceFile, widget: JsxTag, info: EntityInfo, plan: Plan): void {
  const attr = attrNamed(widget, "active");
  if (!attr) return;
  const expr = attrExpression(attr);
  const same = !!info && !!expr && sameActive(file, expr, info) !== undefined;
  const heads = parts(file, "Head").filter((h) => inside(h, widget) && h !== widget);
  const [head] = heads;
  if (same) {
    plan.edits.push({ ...attrRange(attr), text: "", status: "check", message: ACTIVE_NONE });
  } else if (heads.length === 1 && head && !attrNamed(head, "active")) {
    const pos = insertAt(head);
    plan.edits.push({ ...attrRange(attr), text: "", status: "check", message: ACTIVE_NONE });
    plan.edits.push({ start: pos, end: pos, text: ` ${attr.getText()}` });
  } else {
    plan.held.push({ start: attr.getStart(), status: "fix", message: ACTIVE_NONE });
  }
}

export const activeRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-active", () => {
      const plan = emptyPlan();
      const info = firstEntity(file);
      for (const head of parts(file, "Head")) headActive(file, head, info, plan);
      for (const widget of widgetTags(file)) widgetActive(file, widget, info, plan);
      return plan;
    });
  },
};

const GONE =
  "Widget.Content is gone. Put its class and tone on <Widget>, and keep its children where it stood.";

function joinClass(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  const lit = (t: string) => /^"[^"{}]*"$/.test(t);
  if (lit(a) && lit(b)) return `"${a.slice(1, -1)} ${b.slice(1, -1)}"`;
  const bare = (t: string) => (lit(t) ? t : t.replace(/^\{|\}$/g, ""));
  return `{[${bare(a)}, ${bare(b)}]}`;
}

const toneText = (value: string | undefined): string | undefined =>
  value === undefined ? undefined : value.replace(/^["']|["']$/g, "");

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

const CONTENT_ATTRS = ["class", "tone", "accent", "color"];

/** The Widget that holds this Content as its only child, when Content carries nothing but class and tone. */
function contentOwner(content: JsxTag, widgets: readonly JsxTag[]): JsxElement | undefined {
  const parent = content.getParent();
  const owner = Node.isJsxElement(parent) && widgets.includes(parent) ? parent : undefined;
  const allowed = attrsOf(content).every((a) => CONTENT_ATTRS.includes(a.getNameNode().getText()));
  const alone = owner !== undefined && meaningfulChildren(owner).length === 1;
  return alone && Node.isJsxElement(content) && !hasSpread(content) && allowed ? owner : undefined;
}

/** Puts Content's class and tone on the Widget; the message names a tone it replaced. */
function carryContentAttrs(content: JsxTag, owner: JsxElement, plan: Plan): string | undefined {
  const own = {
    klass: attrNamed(content, "class"),
    tone: attrNamed(content, "tone") ?? attrNamed(content, "accent") ?? attrNamed(content, "color"),
  };
  const klass = valueOf(own.klass);
  const tone = valueOf(own.tone);
  const outer = { klass: attrNamed(owner, "class"), tone: attrNamed(owner, "tone") };
  const attrs: { name: string; value: string }[] = [];
  let message: string | undefined;
  const mergedClass = joinClass(valueOf(outer.klass), klass);
  if (mergedClass !== undefined && klass !== undefined)
    attrs.push({ name: "class", value: mergedClass });
  if (tone !== undefined) {
    attrs.push({ name: "tone", value: tone });
    const was = valueOf(outer.tone);
    if (was !== undefined && was !== tone) {
      message = `Widget.Content's tone ${toneText(tone.replace(/^\{|\}$/g, ""))} replaced the Widget's tone ${toneText(was.replace(/^\{|\}$/g, ""))}.`;
    }
  }
  for (const { name, value } of attrs) {
    const existing = name === "class" ? outer.klass : outer.tone;
    if (existing) {
      plan.edits.push({
        start: existing.getStart(),
        end: existing.getEnd(),
        text: `${name}=${value}`,
      });
    } else {
      const pos = insertAt(owner);
      plan.edits.push({ start: pos, end: pos, text: ` ${name}=${value}` });
    }
  }
  return message;
}

function unwrapContent(file: SourceFile, content: JsxTag, owner: JsxElement, plan: Plan): void {
  const message = carryContentAttrs(content, owner, plan);
  const element = content as JsxElement;
  const open = element.getOpeningElement().getEnd();
  const close = element.getClosingElement().getStart();
  plan.edits.push({
    start: content.getStart(),
    end: content.getEnd(),
    text: reindent(file.getFullText().slice(open, close), columnOf(content).indent),
    status: message ? "check" : "done",
    ...(message ? { message } : {}),
  });
}

const isPlainChild = (kid: Node): boolean =>
  Node.isJsxText(kid) ||
  ((Node.isJsxElement(kid) || Node.isJsxSelfClosingElement(kid)) && /^[a-z]/.test(tagText(kid)));

/** Wraps a Widget's plain children in a Layer; false when the Widget is not plain or already draws parts. */
function layerPlain(file: SourceFile, widget: JsxElement, plan: Plan, imports: PlanImports): void {
  const kids = meaningfulChildren(widget);
  const plain = kids.length > 0 && kids.every(isPlainChild);
  const locals = new Set(widgetTags(file).map((t) => tagText(t)));
  const hasPart = widget
    .getDescendants()
    .some(
      (d) => isTag(d) && tagText(d).includes(".") && locals.has(tagText(d).split(".")[0] ?? ""),
    );
  if (!plain || hasPart || dialogTags(file).includes(widget)) return;
  const local = imports.local("Widget", [SDK], SDK);
  if (local === undefined) return;
  const text = file.getFullText();
  const open = widget.getOpeningElement().getEnd();
  const close = widget.getClosingElement().getStart();
  const inner = text.slice(open, close);
  const outer = columnOf(widget).indent;
  const body = /^\s*\n/.test(inner)
    ? `\n${outer}  <${local}.Layer>\n${outer}    ${reindent(inner, `${outer}    `)}\n${outer}  </${local}.Layer>\n${outer}`
    : `<${local}.Layer>${inner}</${local}.Layer>`;
  plan.edits.push({ start: open, end: close, text: body, status: "done" });
}

export const contentRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-content", (_f, imports) => {
      const plan = emptyPlan();
      const contents = parts(file, "Content");
      const widgets = widgetTags(file);
      for (const content of contents) {
        const owner = contentOwner(content, widgets);
        if (owner) unwrapContent(file, content, owner, plan);
        else plan.held.push({ start: content.getStart(), status: "fix", message: GONE });
      }
      for (const widget of widgets) {
        if (!Node.isJsxElement(widget) || contents.some((c) => c.getParent() === widget)) continue;
        layerPlain(file, widget, plan, imports);
      }
      if (plan.edits.length) imports.prune([SDK], "WidgetContent");
      return plan;
    });
  },
};

function valueOf(attr: ReturnType<typeof attrNamed>): string | undefined {
  if (!attr) return undefined;
  const init = attr.getInitializer();
  return init?.getText();
}

const TILE_KEYS = new Set(["icon", "tone", "backdrop"]);

/** The backdrop `src` insertion a dialog tile asks for, `null` when it needs none, undefined when it cannot be placed. */
function tileBackdrop(file: SourceFile, object: ObjectLiteralExpression): Edit | null | undefined {
  const props = object.getProperties();
  const backdrop = props.find((p) => Node.isPropertyAssignment(p) && p.getName() === "backdrop");
  const value =
    backdrop && Node.isPropertyAssignment(backdrop) ? backdrop.getInitializer() : undefined;
  if (!value) return null;
  const bare = parts(file, "Backdrop").filter((b) => !attrNamed(b, "src"));
  const [target] = bare;
  if (bare.length !== 1 || !target) return undefined;
  const pos = insertAt(target);
  return { start: pos, end: pos, text: ` src={${value.getText()}}` };
}

function tileEdits(file: SourceFile, attr: JsxAttribute, plan: Plan, message: string): void {
  const object = attrExpression(attr);
  const known =
    object &&
    Node.isObjectLiteralExpression(object) &&
    object
      .getProperties()
      .map((p) => (Node.isPropertyAssignment(p) ? p.getName() : ""))
      .every((key) => TILE_KEYS.has(key));
  const backdrop = known ? tileBackdrop(file, object) : undefined;
  if (!known || backdrop === undefined) {
    plan.held.push({ start: attr.getStart(), status: "fix", message });
    return;
  }
  if (backdrop) plan.edits.push(backdrop);
  plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
}

export const tileRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-tile", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-tile");
      for (const dialog of dialogTags(file)) {
        const attr = attrNamed(dialog, "tile");
        if (attr) tileEdits(file, attr, plan, message);
      }
      return plan;
    });
  },
};
