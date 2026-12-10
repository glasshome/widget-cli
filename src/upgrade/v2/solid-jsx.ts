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
import { asCondition, asOperand, ruleWhy } from "./solid-kit";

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

const DELEGATED: ReadonlySet<string> = new Set([
  "beforeinput",
  "click",
  "dblclick",
  "contextmenu",
  "focusin",
  "focusout",
  "input",
  "keydown",
  "keyup",
  "mousedown",
  "mousemove",
  "mouseout",
  "mouseover",
  "mouseup",
  "pointerdown",
  "pointermove",
  "pointerout",
  "pointerover",
  "pointerup",
  "touchend",
  "touchmove",
  "touchstart",
]);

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
          const delegated = DELEGATED.has(event);
          plan.edits.push({
            ...renameAttr(attr, `on${camel}`),
            ...(delegated
              ? {
                  status: "check" as const,
                  message: `on:${event} was a native listener; on${camel} is delegated, so handler timing and stopPropagation order can differ. Check it still behaves.`,
                }
              : {}),
          });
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

type NsEffect = { edit: Edit } | { held: string };

/** What an `attr:` value becomes: a boolean words string, a held note, or a plain rename. */
function attrNamespace(attr: JsxAttribute, name: string, expr: Node | undefined): NsEffect {
  const start = attr.getStart();
  if (!expr) return { edit: renameAttr(attr, name) };
  if (Node.isTrueLiteral(expr) || Node.isFalseLiteral(expr)) {
    return {
      edit: { start, end: attr.getEnd(), text: `${name}="${expr.getText()}"`, status: "done" },
    };
  }
  const words = wordsFor(expr, "true", "false");
  if (words) {
    return {
      edit: {
        start,
        end: attr.getEnd(),
        text: `${name}={${words.text}}`,
        status: words.status,
        ...(words.status === "check" ? { message: NULLABLE_NOTE } : {}),
      },
    };
  }
  return shapeOf(expr) === "unsure"
    ? { held: maybeBoolean(name) }
    : { edit: renameAttr(attr, name) };
}

/** What a `bool:` value becomes: a conditional empty string, a rename, or a held note. */
function boolNamespace(attr: JsxAttribute, name: string, expr: Node | undefined): NsEffect {
  if (!attr.getInitializer()) return { edit: renameAttr(attr, name) };
  if (!expr) return { held: `Write ${name}={cond ? "" : undefined} by hand.` };
  return {
    edit: {
      start: attr.getStart(),
      end: attr.getEnd(),
      text: `${name}={${asCondition(expr)} ? "" : undefined}`,
      status: "done",
    },
  };
}

function namespaceEffect(attr: JsxAttribute, kind: string, name: string): NsEffect {
  if (kind === "prop") return { held: "Set the property in a ref." };
  if (siblingNames(attr).has(name)) {
    return { held: `${name} is already set on this element. Merge the two by hand.` };
  }
  const expr = valueExpression(attr);
  return kind === "attr" ? attrNamespace(attr, name, expr) : boolNamespace(attr, name, expr);
}

export const attrNs: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-attr-ns", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const match = /^(attr|bool|prop):(.+)$/.exec(attrName(attr));
        if (!match) continue;
        const [, kind = "", name = ""] = match;
        const effect = namespaceEffect(attr, kind, name);
        if ("edit" in effect) plan.edits.push(effect.edit);
        else plan.held.push({ start: attr.getStart(), status: "fix", message: effect.held });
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

function directiveEdits(opening: Opening, plan: Plan): void {
  const uses = opening
    .getAttributes()
    .filter((a): a is JsxAttribute => Node.isJsxAttribute(a) && attrName(a).startsWith("use:"));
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
    return;
  }
  const values = uses.map((use) => {
    const init = use.getInitializer();
    return init && Node.isStringLiteral(init)
      ? init.getText()
      : (valueExpression(use)?.getText() ?? "true");
  });
  const param = elementName([...values, ...uses.map((use) => attrName(use).slice(4))]);
  const calls = uses.map(
    (use, index) => `(${param}) => ${attrName(use).slice(4)}(${param}, () => ${values[index]})`,
  );
  const [first, ...rest] = uses;
  if (!first) return;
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

export const directiveRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-directive", () => {
      const plan: Plan = { edits: [], held: [] };
      const done = new Set<Opening>();
      for (const attr of intrinsicAttributes(file)) {
        const opening = openingOfAttribute(attr);
        if (!opening || !attrName(attr).startsWith("use:") || done.has(opening)) continue;
        done.add(opening);
        directiveEdits(opening, plan);
      }
      return plan;
    });
  },
};

const CLASSLIST_HELD =
  "classList beside spread props or without a value is left as written. Merge it into class by hand.";

/** The text of a `class` attribute's value, undefined when it has none or is not a string or an expression. */
function classText(classAttr: JsxAttribute | undefined): string | undefined {
  const init = classAttr?.getInitializer();
  if (!init) return undefined;
  if (Node.isStringLiteral(init)) return init.getText();
  return Node.isJsxExpression(init) ? init.getExpression()?.getText() : undefined;
}

function classListEdits(list: JsxAttribute): Edit[] | undefined {
  const attrs = openingOfAttribute(list)?.getAttributes() ?? [];
  const listValue = valueExpression(list);
  const found = attrs.find((a) => Node.isJsxAttribute(a) && attrName(a) === "class");
  const classAttr = found && Node.isJsxAttribute(found) ? found : undefined;
  const classValue = classText(classAttr);
  const unsafe =
    attrs.some((a) => Node.isJsxSpreadAttribute(a)) ||
    !listValue ||
    (classAttr !== undefined && classValue === undefined);
  if (unsafe) return undefined;
  if (classAttr && classValue !== undefined) {
    return [
      {
        start: classAttr.getStart(),
        end: classAttr.getEnd(),
        text: `class={[${classValue}, ${listValue.getText()}]}`,
        status: "done",
      },
      removal(list),
    ];
  }
  return [
    {
      start: list.getStart(),
      end: list.getEnd(),
      text: `class={${listValue.getText()}}`,
      status: "done",
    },
  ];
}

export const classListRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-classlist", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const list of intrinsicAttributes(file)) {
        if (attrName(list) !== "classList") continue;
        const edits = classListEdits(list);
        if (edits) plan.edits.push(...edits);
        else plan.held.push({ start: list.getStart(), status: "fix", message: CLASSLIST_HELD });
      }
      return plan;
    });
  },
};

type Shape = "none" | "boolean" | "nullable" | "unsure";

function shapeOf(expr: Node): Shape {
  const type = expr.getType();
  if (type.isAny() || type.isUnknown() || type.isTypeParameter()) return "unsure";
  const parts = type.isUnion() ? type.getUnionTypes() : [type];
  const nullish = parts.some((p) => p.isUndefined() || p.isNull());
  const rest = parts.filter((p) => !p.isUndefined() && !p.isNull());
  if (rest.some((p) => p.isAny() || p.isUnknown() || p.isTypeParameter())) return "unsure";
  const bools = rest.filter((p) => p.isBooleanLiteral() || p.isBoolean());
  if (!bools.length) return "none";
  if (bools.length < rest.length) return "unsure";
  return nullish ? "nullable" : "boolean";
}

const maybeBoolean = (name: string) =>
  `${name} may hold a boolean. Solid 2 writes true as an empty value and removes false. Write x ? "true" : "false" (or String(x)) if the page reads the word.`;

function wordsFor(
  expr: Node,
  yes: string,
  no: string,
): { text: string; status: "done" | "check" } | undefined {
  const shape = shapeOf(expr);
  const operand = asOperand(expr);
  if (shape === "boolean") return { text: `${operand} ? "${yes}" : "${no}"`, status: "done" };
  if (shape === "nullable") {
    return {
      text: `${operand} == null ? undefined : ${operand} ? "${yes}" : "${no}"`,
      status: "check",
    };
  }
  return undefined;
}

const NULLABLE_NOTE =
  "Rewritten so an undefined value still removes the attribute; check the page reads the word.";

function stringify(attr: JsxAttribute, prefix: string, plan: Plan): void {
  const name = attrName(attr);
  const expr = valueExpression(attr);
  const init = attr.getInitializer();
  if (!name.startsWith(prefix) || !expr || !init) return;
  const range = { start: init.getStart(), end: init.getEnd() };
  const unsure = () =>
    plan.held.push({ start: attr.getStart(), status: "fix", message: maybeBoolean(name) });
  if (Node.isTrueLiteral(expr) || Node.isFalseLiteral(expr)) {
    plan.edits.push({ ...range, text: `"${expr.getText()}"`, status: "done" });
    return;
  }
  const flag =
    Node.isBinaryExpression(expr) &&
    expr.getOperatorToken().getText() === "||" &&
    expr.getRight().getText() === "undefined"
      ? expr.getLeft()
      : undefined;
  if (flag) {
    const shape = shapeOf(flag);
    if (shape === "boolean") {
      plan.edits.push({
        ...range,
        text: `{${asOperand(flag)} ? "true" : undefined}`,
        status: "done",
      });
    } else if (shape !== "none") unsure();
    return;
  }
  const words = wordsFor(expr, "true", "false");
  if (words) {
    plan.edits.push({
      ...range,
      text: `{${words.text}}`,
      status: words.status,
      ...(words.status === "check" ? { message: NULLABLE_NOTE } : {}),
    });
  } else if (shapeOf(expr) === "unsure") unsure();
}

function stringRule(rule: "S2-bool-attr" | "S2-aria-bool", prefix: string): RuleImpl {
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, rule, () => {
        const plan: Plan = { edits: [], held: [] };
        for (const attr of intrinsicAttributes(file)) stringify(attr, prefix, plan);
        return plan;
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

function enumEffect(
  attr: JsxAttribute,
  name: string,
  yes: string,
  no: string,
): NsEffect | undefined {
  const range = { start: attr.getStart(), end: attr.getEnd(), status: "done" as const };
  const expr = valueExpression(attr);
  if (!attr.getInitializer() || (expr && Node.isTrueLiteral(expr))) {
    return { edit: { ...range, text: `${name}="${yes}"` } };
  }
  if (!expr) return undefined;
  if (Node.isFalseLiteral(expr)) return { edit: { ...range, text: `${name}="${no}"` } };
  const words = wordsFor(expr, yes, no);
  if (words) {
    return {
      edit: {
        ...range,
        status: words.status,
        text: `${name}={${words.text}}`,
        ...(words.status === "check" ? { message: NULLABLE_NOTE } : {}),
      },
    };
  }
  return shapeOf(expr) === "unsure"
    ? {
        held: `${name} may hold a boolean. Solid 2 writes true as an empty value and removes false. Write x ? "${yes}" : "${no}" if the page reads the word.`,
      }
    : undefined;
}

export const enumAttr: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-enum-attr", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const attr of intrinsicAttributes(file)) {
        const name = attrName(attr);
        const words = ENUM_ATTRS[name];
        if (!words) continue;
        const effect = enumEffect(attr, name, words[0], words[1]);
        if (!effect) continue;
        if ("edit" in effect) plan.edits.push(effect.edit);
        else plan.held.push({ start: attr.getStart(), status: "fix", message: effect.held });
      }
      return plan;
    });
  },
};
