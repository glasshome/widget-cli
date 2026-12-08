import { type JsxAttribute, Node, type SourceFile } from "ts-morph";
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
import { rewriteFile } from "./solid-edit";
import { asOperand, ruleWhy } from "./solid-kit";
import {
  attrExpression,
  columnOf,
  dropAttrs,
  insertAt,
  partTags,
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

export const toneRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-tone", () => {
      const plan = emptyPlan();
      for (const el of widgetTags(file)) {
        const color = attrNamed(el, "color");
        const accent = attrNamed(el, "accent");
        const tone = attrNamed(el, "tone");
        const colorTo = attrNamed(el, "colorTo");
        if (colorTo && !attrNamed(el, "toneTo")) {
          const name = colorTo.getNameNode();
          plan.edits.push({
            start: name.getStart(),
            end: name.getEnd(),
            text: "toneTo",
            status: "done",
          });
        }
        const source = color ?? accent;
        if (!source) continue;
        if (color && accent) {
          plan.held.push({ start: source.getStart(), status: "fix", message: ruleWhy("C-tone") });
          continue;
        }
        if (!tone) {
          const name = source.getNameNode();
          plan.edits.push({
            start: name.getStart(),
            end: name.getEnd(),
            text: "tone",
            status: "done",
          });
          continue;
        }
        const value = attrExpression(source);
        const base = attrExpression(tone);
        if (!value || !base) continue;
        const text = Node.isStringLiteral(value)
          ? `tone=${source.getInitializer()?.getText() ?? ""}`
          : `tone={${asOperand(value)} ?? ${asOperand(base)}}`;
        plan.edits.push({ start: tone.getStart(), end: tone.getEnd(), text, status: "done" });
        plan.edits.push({ ...attrRange(source), text: "" });
      }
      return plan;
    });
  },
};

export const headFacts: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-head-facts", () => {
      const plan = emptyPlan();
      const why = ruleWhy("C-head-facts");
      const name = widgetNameOf(ctx, file);
      const icon = (() => {
        const rel = file.getFilePath().split("/src/")[1]?.split("/")[0];
        return rel && ctx.widgets.includes(rel) ? ctx.manifestIcon(rel) : undefined;
      })();
      const info = firstEntity(file);
      for (const head of parts(file, "Head")) {
        const homeName = attrNamed(head, "homeName");
        const nameAttr = attrNamed(head, "name");
        const expr = attrExpression(nameAttr);
        const iconAttr = attrNamed(head, "icon");
        const count = attrNamed(head, "count");
        const same = (attr: JsxAttribute | undefined) => (attr ? [attr] : []);
        const quiet = [
          ...same(
            iconAttr && icon !== undefined && stringValue(iconAttr) === icon ? iconAttr : undefined,
          ),
          ...same(
            count && info && valueText(count) === `props.config.${info.field}.length`
              ? count
              : undefined,
          ),
        ];
        const loud = [
          ...same(nameAttr && expr && chainKinds(expr, name) ? nameAttr : undefined),
          ...same(homeName),
        ];
        const all = [...loud, ...quiet];
        plan.edits.push(
          ...dropAttrs(
            head,
            all,
            loud.length ? { status: "check", message: why } : { status: "done" },
          ),
        );
      }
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

export const glyphRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-glyph", (_f, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-glyph");
      const heads = parts(file, "Head");
      for (const glyph of parts(file, "Glyph")) {
        const head = siblingsOf(glyph).filter(
          (kid): kid is JsxTag => isTag(kid) && heads.includes(kid),
        );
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
          continue;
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
      if (plan.edits.length) imports.prune([SDK], "WidgetGlyph");
      return plan;
    });
  },
};

export const activeRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-active", () => {
      const plan = emptyPlan();
      const info = firstEntity(file);
      const open = ruleWhy("C-active");
      const none =
        "Widget takes no active. The Head reads it from the first entity; pass active on Widget.Head to say otherwise.";
      for (const head of parts(file, "Head")) {
        const attr = attrNamed(head, "active");
        const expr = attrExpression(attr);
        const verdict = info && expr ? sameActive(file, expr, info) : undefined;
        if (!attr || !verdict) continue;
        plan.edits.push(
          ...dropAttrs(
            head,
            [attr],
            verdict === "open" ? { status: "check", message: open } : { status: "done" },
          ),
        );
      }
      for (const widget of widgetTags(file)) {
        const attr = attrNamed(widget, "active");
        if (!attr) continue;
        const expr = attrExpression(attr);
        const same = !!info && !!expr && sameActive(file, expr, info) !== undefined;
        const heads = parts(file, "Head").filter((h) => inside(h, widget) && h !== widget);
        const [head] = heads;
        if (same) {
          plan.edits.push({ ...attrRange(attr), text: "", status: "check", message: none });
        } else if (heads.length === 1 && head && !attrNamed(head, "active")) {
          const pos = insertAt(head);
          plan.edits.push({ ...attrRange(attr), text: "", status: "check", message: none });
          plan.edits.push({ start: pos, end: pos, text: ` ${attr.getText()}` });
        } else {
          plan.held.push({ start: attr.getStart(), status: "fix", message: none });
        }
      }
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

function reindent(body: string, indent: string): string {
  const lines = body
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "")
    .split("\n");
  const width = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)?.[0].length ?? 0),
  );
  return lines
    .map((l) => (l.trim() ? indent + l.slice(width) : l))
    .join("\n")
    .trimStart();
}

export const contentRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-content", (_f, imports) => {
      const plan = emptyPlan();
      const text = file.getFullText();
      const contents = parts(file, "Content");
      const widgets = widgetTags(file);
      for (const content of contents) {
        const parent = content.getParent();
        const owner = Node.isJsxElement(parent) && widgets.includes(parent) ? parent : undefined;
        const kids = owner ? meaningfulChildren(owner) : [];
        const allowed = attrsOf(content).every((a) =>
          ["class", "tone", "accent", "color"].includes(a.getNameNode().getText()),
        );
        if (
          !owner ||
          kids.length !== 1 ||
          !Node.isJsxElement(content) ||
          hasSpread(content) ||
          !allowed
        ) {
          plan.held.push({ start: content.getStart(), status: "fix", message: GONE });
          continue;
        }
        const own = {
          klass: attrNamed(content, "class"),
          tone:
            attrNamed(content, "tone") ??
            attrNamed(content, "accent") ??
            attrNamed(content, "color"),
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
        const open = content.getOpeningElement().getEnd();
        const close = content.getClosingElement().getStart();
        plan.edits.push({
          start: content.getStart(),
          end: content.getEnd(),
          text: reindent(text.slice(open, close), columnOf(content).indent),
          status: message ? "check" : "done",
          ...(message ? { message } : {}),
        });
      }
      for (const widget of widgets) {
        if (!Node.isJsxElement(widget) || contents.some((c) => c.getParent() === widget)) continue;
        const kids = meaningfulChildren(widget);
        const plain =
          kids.length > 0 &&
          kids.every(
            (kid) =>
              Node.isJsxText(kid) ||
              ((Node.isJsxElement(kid) || Node.isJsxSelfClosingElement(kid)) &&
                /^[a-z]/.test(tagText(kid))),
          );
        const locals = new Set(widgetTags(file).map((t) => tagText(t)));
        const hasPart = widget
          .getDescendants()
          .some(
            (d) =>
              isTag(d) && tagText(d).includes(".") && locals.has(tagText(d).split(".")[0] ?? ""),
          );
        if (!plain || hasPart || dialogTags(file).includes(widget)) continue;
        const local = imports.local("Widget", [SDK], SDK);
        if (local === undefined) continue;
        const open = widget.getOpeningElement().getEnd();
        const close = widget.getClosingElement().getStart();
        const inner = text.slice(open, close);
        const outer = columnOf(widget).indent;
        const body = /^\s*\n/.test(inner)
          ? `\n${outer}  <${local}.Layer>\n${outer}    ${reindent(inner, `${outer}    `)}\n${outer}  </${local}.Layer>\n${outer}`
          : `<${local}.Layer>${inner}</${local}.Layer>`;
        plan.edits.push({ start: open, end: close, text: body, status: "done" });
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

export const tileRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-tile", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-tile");
      for (const dialog of dialogTags(file)) {
        const attr = attrNamed(dialog, "tile");
        if (!attr) continue;
        const object = attrExpression(attr);
        if (!object || !Node.isObjectLiteralExpression(object)) {
          plan.held.push({ start: attr.getStart(), status: "fix", message });
          continue;
        }
        const props = object.getProperties();
        const keys = props.map((p) => (Node.isPropertyAssignment(p) ? p.getName() : ""));
        if (!keys.every((key) => TILE_KEYS.has(key))) {
          plan.held.push({ start: attr.getStart(), status: "fix", message });
          continue;
        }
        const backdrop = props.find(
          (p) => Node.isPropertyAssignment(p) && p.getName() === "backdrop",
        );
        const value =
          backdrop && Node.isPropertyAssignment(backdrop) ? backdrop.getInitializer() : undefined;
        if (value) {
          const bare = parts(file, "Backdrop").filter((b) => !attrNamed(b, "src"));
          const [target] = bare;
          if (bare.length !== 1 || !target) {
            plan.held.push({ start: attr.getStart(), status: "fix", message });
            continue;
          }
          const pos = insertAt(target);
          plan.edits.push({ start: pos, end: pos, text: ` src={${value.getText()}}` });
        }
        plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
      }
      return plan;
    });
  },
};
