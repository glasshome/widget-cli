import {
  type JsxAttribute,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { asCondition, ruleWhy } from "./solid-kit";

const EVENT_NAMES = [
  "Abort",
  "AnimationCancel",
  "AnimationEnd",
  "AnimationIteration",
  "AnimationStart",
  "AuxClick",
  "BeforeInput",
  "Blur",
  "Cancel",
  "CanPlay",
  "CanPlayThrough",
  "Change",
  "Click",
  "Close",
  "CompositionEnd",
  "CompositionStart",
  "CompositionUpdate",
  "ContextMenu",
  "Copy",
  "CueChange",
  "Cut",
  "DblClick",
  "Drag",
  "DragEnd",
  "DragEnter",
  "DragLeave",
  "DragOver",
  "DragStart",
  "Drop",
  "DurationChange",
  "Emptied",
  "Ended",
  "Error",
  "Focus",
  "FocusIn",
  "FocusOut",
  "FormData",
  "GotPointerCapture",
  "Input",
  "Invalid",
  "KeyDown",
  "KeyPress",
  "KeyUp",
  "Load",
  "LoadedData",
  "LoadedMetadata",
  "LoadStart",
  "LostPointerCapture",
  "MouseDown",
  "MouseEnter",
  "MouseLeave",
  "MouseMove",
  "MouseOut",
  "MouseOver",
  "MouseUp",
  "Paste",
  "Pause",
  "Play",
  "Playing",
  "PointerCancel",
  "PointerDown",
  "PointerEnter",
  "PointerLeave",
  "PointerMove",
  "PointerOut",
  "PointerOver",
  "PointerUp",
  "Progress",
  "RateChange",
  "Reset",
  "Resize",
  "Scroll",
  "ScrollEnd",
  "Seeked",
  "Seeking",
  "Select",
  "SelectStart",
  "SlotChange",
  "Stalled",
  "Submit",
  "Suspend",
  "TimeUpdate",
  "Toggle",
  "TouchCancel",
  "TouchEnd",
  "TouchMove",
  "TouchStart",
  "TransitionCancel",
  "TransitionEnd",
  "TransitionRun",
  "TransitionStart",
  "VolumeChange",
  "Waiting",
  "Wheel",
];

const EVENT_CASE: ReadonlyMap<string, string> = new Map(
  EVENT_NAMES.map((name) => [name.toLowerCase(), name]),
);

type Opening = JsxOpeningElement | JsxSelfClosingElement;

function openingOfAttribute(attr: JsxAttribute): Opening | undefined {
  const element = attr.getParent()?.getParent();
  return element && (Node.isJsxOpeningElement(element) || Node.isJsxSelfClosingElement(element))
    ? element
    : undefined;
}

function intrinsicAttributes(file: SourceFile): JsxAttribute[] {
  return file.getDescendantsOfKind(SyntaxKind.JsxAttribute).filter((attr) => {
    const tag = openingOfAttribute(attr)?.getTagNameNode();
    return tag !== undefined && Node.isIdentifier(tag) && /^[a-z]/.test(tag.getText());
  });
}

function valueExpression(attr: JsxAttribute): Node | undefined {
  const init = attr.getInitializer();
  return init && Node.isJsxExpression(init) ? init.getExpression() : undefined;
}

function attrName(attr: JsxAttribute): string {
  return attr.getNameNode().getText();
}

function removal(attr: JsxAttribute): Edit {
  return { start: attr.getFullStart(), end: attr.getEnd(), text: "" };
}

function renameAttr(attr: JsxAttribute, name: string): Edit {
  const node = attr.getNameNode();
  return { start: node.getStart(), end: node.getEnd(), text: name, status: "done" };
}

export const eventsNs: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-events-ns", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const match = /^(on|oncapture):(.+)$/.exec(attrName(attr));
        if (!match) continue;
        const [, kind, event = ""] = match;
        const camel = EVENT_CASE.get(event);
        if (kind === "on" && camel) {
          plan.edits.push(renameAttr(attr, `on${camel}`));
          continue;
        }
        const handler = valueExpression(attr)?.getText() ?? "handler";
        const capture = kind === "oncapture" ? ", true" : "";
        plan.held.push({
          start: attr.getStart(),
          status: "fix",
          message: `Add it in a ref: ref={(el) => el.addEventListener("${event}", ${handler}${capture})}.`,
        });
      }
      return plan;
    });
  },
};

export const eventsLower: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-events-lower", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const name = attrName(attr);
        const camel = /^on[a-z]+$/.test(name) ? EVENT_CASE.get(name.slice(2)) : undefined;
        if (!camel || Node.isStringLiteral(attr.getInitializer())) continue;
        plan.edits.push(renameAttr(attr, `on${camel}`));
      }
      return plan;
    });
  },
};

function siblingNames(attr: JsxAttribute): Set<string> {
  const opening = openingOfAttribute(attr);
  return new Set(
    (opening?.getAttributes() ?? []).flatMap((a) => (Node.isJsxAttribute(a) ? [attrName(a)] : [])),
  );
}

export const attrNs: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-attr-ns", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const match = /^(attr|bool|prop):(.+)$/.exec(attrName(attr));
        if (!match) continue;
        const [, kind, name = ""] = match;
        const start = attr.getStart();
        const init = attr.getInitializer();
        const expr = valueExpression(attr);
        if (kind === "prop") {
          plan.held.push({ start, status: "fix", message: "Set the property in a ref." });
        } else if (siblingNames(attr).has(name)) {
          plan.held.push({
            start,
            status: "fix",
            message: `${name} is already set on this element. Merge the two by hand.`,
          });
        } else if (kind === "attr") {
          plan.edits.push(renameAttr(attr, name));
        } else if (!init) {
          plan.edits.push(renameAttr(attr, name));
        } else if (expr) {
          plan.edits.push({
            start,
            end: attr.getEnd(),
            text: `${name}={${asCondition(expr)} ? "" : undefined}`,
            status: "done",
          });
        } else {
          plan.held.push({
            start,
            status: "fix",
            message: `Write ${name}={cond ? "" : undefined} by hand.`,
          });
        }
      }
      return plan;
    });
  },
};

const ELEMENT_NAMES = ["el", "node", "target", "host"];

function elementName(texts: readonly string[]): string {
  const taken = (name: string) => texts.some((text) => new RegExp(`\\b${name}\\b`).test(text));
  return ELEMENT_NAMES.find((name) => !taken(name)) ?? "element";
}

export const directiveRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-directive", () => {
      const plan: Plan = { edits: [], held: [] };
      const done = new Set<Opening>();
      for (const attr of intrinsicAttributes(file)) {
        const opening = openingOfAttribute(attr);
        if (!opening || !attrName(attr).startsWith("use:") || done.has(opening)) continue;
        done.add(opening);
        const uses = opening
          .getAttributes()
          .filter(
            (a): a is JsxAttribute => Node.isJsxAttribute(a) && attrName(a).startsWith("use:"),
          );
        const plain = uses.every((use) => {
          const init = use.getInitializer();
          return !init || Node.isStringLiteral(init) || valueExpression(use) !== undefined;
        });
        const hasRef = opening
          .getAttributes()
          .some((a) => Node.isJsxAttribute(a) && attrName(a) === "ref");
        if (hasRef || !plain) {
          for (const use of uses) {
            plan.held.push({
              start: use.getStart(),
              status: "fix",
              message: hasRef
                ? "This element already has a ref. Call the directive from inside it: ref={(el) => fn(el, () => value)}."
                : "Write ref={(el) => fn(el, () => value)} by hand.",
            });
          }
          continue;
        }
        const values = uses.map((use) => {
          const init = use.getInitializer();
          return init && Node.isStringLiteral(init)
            ? init.getText()
            : (valueExpression(use)?.getText() ?? "true");
        });
        const param = elementName([...values, ...uses.map((use) => attrName(use).slice(4))]);
        const calls = uses.map(
          (use, index) =>
            `(${param}) => ${attrName(use).slice(4)}(${param}, () => ${values[index]})`,
        );
        const [first, ...rest] = uses;
        if (!first) continue;
        plan.edits.push(
          {
            start: first.getStart(),
            end: first.getEnd(),
            text: calls.length === 1 ? `ref={${calls[0]}}` : `ref={[${calls.join(", ")}]}`,
            status: "check",
            message: ruleWhy("S2-directive"),
          },
          ...rest.map(removal),
        );
      }
      return plan;
    });
  },
};

const CLASSLIST_HELD =
  "classList beside spread props or without a value is left as written. Merge it into class by hand.";

export const classListRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-classlist", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const list of intrinsicAttributes(file)) {
        if (attrName(list) !== "classList") continue;
        const opening = openingOfAttribute(list);
        const attrs = opening?.getAttributes() ?? [];
        const listValue = valueExpression(list);
        const classAttr = attrs.find((a) => Node.isJsxAttribute(a) && attrName(a) === "class");
        const classInit =
          classAttr && Node.isJsxAttribute(classAttr) ? classAttr.getInitializer() : undefined;
        const classValue = classInit
          ? Node.isStringLiteral(classInit)
            ? classInit.getText()
            : Node.isJsxExpression(classInit)
              ? classInit.getExpression()?.getText()
              : undefined
          : undefined;
        const unsafe =
          attrs.some((a) => Node.isJsxSpreadAttribute(a)) ||
          !listValue ||
          (classAttr !== undefined && classValue === undefined);
        if (unsafe) {
          plan.held.push({ start: list.getStart(), status: "fix", message: CLASSLIST_HELD });
        } else if (classAttr && Node.isJsxAttribute(classAttr) && classValue !== undefined) {
          plan.edits.push(
            {
              start: classAttr.getStart(),
              end: classAttr.getEnd(),
              text: `class={[${classValue}, ${listValue.getText()}]}`,
              status: "done",
            },
            removal(list),
          );
        } else {
          plan.edits.push({
            start: list.getStart(),
            end: list.getEnd(),
            text: `class={${listValue.getText()}}`,
            status: "done",
          });
        }
      }
      return plan;
    });
  },
};

function isBooleanTyped(node: Node): boolean {
  const type = node.getType();
  return type.isBoolean() || type.isBooleanLiteral();
}

function stringify(attr: JsxAttribute, prefix: string): Edit | undefined {
  const name = attrName(attr);
  const expr = valueExpression(attr);
  if (!name.startsWith(prefix) || !expr) return undefined;
  const init = attr.getInitializer();
  if (!init) return undefined;
  const range = { start: init.getStart(), end: init.getEnd() };
  if (Node.isTrueLiteral(expr) || Node.isFalseLiteral(expr)) {
    return { ...range, text: `"${expr.getText()}"`, status: "done" };
  }
  if (
    Node.isBinaryExpression(expr) &&
    expr.getOperatorToken().getText() === "||" &&
    expr.getRight().getText() === "undefined" &&
    isBooleanTyped(expr.getLeft())
  ) {
    return {
      ...range,
      text: `{${asCondition(expr.getLeft())} ? "true" : undefined}`,
      status: "done",
    };
  }
  if (!isBooleanTyped(expr)) return undefined;
  return { ...range, text: `{${asCondition(expr)} ? "true" : "false"}`, status: "done" };
}

function stringRule(rule: "S2-bool-attr" | "S2-aria-bool", prefix: string): RuleImpl {
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, rule, () => {
        const edits = intrinsicAttributes(file).flatMap((attr) => stringify(attr, prefix) ?? []);
        return { edits, held: [] };
      });
    },
  };
}

export const boolAttr = stringRule("S2-bool-attr", "data-");
export const ariaBool = stringRule("S2-aria-bool", "aria-");

const ENUM_ATTRS: Readonly<Record<string, readonly [string, string]>> = {
  spellcheck: ["true", "false"],
  draggable: ["true", "false"],
  contenteditable: ["true", "false"],
  translate: ["yes", "no"],
  autocorrect: ["on", "off"],
};

export const enumAttr: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-enum-attr", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const name = attrName(attr);
        const words = ENUM_ATTRS[name];
        if (!words) continue;
        const [yes, no] = words;
        const init = attr.getInitializer();
        const expr = valueExpression(attr);
        const range = { start: attr.getStart(), end: attr.getEnd(), status: "done" as const };
        if (!init) plan.edits.push({ ...range, text: `${name}="${yes}"` });
        else if (expr && Node.isTrueLiteral(expr))
          plan.edits.push({ ...range, text: `${name}="${yes}"` });
        else if (expr && Node.isFalseLiteral(expr))
          plan.edits.push({ ...range, text: `${name}="${no}"` });
        else if (expr && isBooleanTyped(expr)) {
          plan.edits.push({
            ...range,
            text: `${name}={${asCondition(expr)} ? "${yes}" : "${no}"}`,
          });
        }
      }
      return plan;
    });
  },
};
