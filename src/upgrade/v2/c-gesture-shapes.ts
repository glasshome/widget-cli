import { type CallExpression, Node, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { localReferences } from "./ast";
import { configObject, holdParts } from "./c-gestures";
import { UI_AND_SDK, emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import { attrNamed, type JsxTag, propertyKey, tagsNamed } from "./jsx-tools";
import { importedCalls, localsOf, SDK } from "./sdk-kit";
import { type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";
import { attrExpression, unwrapParens, widgetTags } from "./widget-kit";

const RANGE_KEYS = ["min", "max", "step"] as const;
const DELAY_GONE = "<Widget> holds after its own delay; the delay this hold set is gone.";
const LABEL_GONE =
  "A row's slider is named by its name. Put any extra word in the row's aria-label.";
const SPREAD_BOUNDS =
  "Slide bounds that came from a spread now sit in range. Check that the spread names both min and max.";
const HOLD_SHAPE = "hold takes a function, as on <Widget>. Pass the action itself.";

/** True when the hook's result feeds a `gestures` attribute, which C-widget-gestures owns. */
function feedsGesturesAttr(call: CallExpression): boolean {
  const decl = call.getParent();
  const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
  if (!name || !Node.isIdentifier(name)) return false;
  return localReferences(name).some((ref) => {
    const holder = ref.getParent();
    const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
    return Node.isJsxAttribute(attr) && attr.getNameNode().getText() === "gestures";
  });
}

function rowTags(file: SourceFile): JsxTag[] {
  const sheets = localsOf(file, [SDK], "Sheet").map((local) => `${local}.Row`);
  return tagsNamed(file, [...localsOf(file, UI_AND_SDK, "PanelRow"), ...sheets]);
}

interface SlideSite {
  value: Node;
  row: boolean;
}

function slideSites(file: SourceFile, hooks: readonly ObjectLiteralExpression[]): SlideSite[] {
  const sites: SlideSite[] = [];
  const fromAttr = (el: JsxTag, row: boolean) => {
    const value = unwrapParens(attrExpression(attrNamed(el, "slide")));
    if (value) sites.push({ value, row });
  };
  for (const el of widgetTags(file)) fromAttr(el, false);
  for (const el of rowTags(file)) fromAttr(el, true);
  for (const object of hooks) {
    const prop = object.getProperty("slide");
    const value = Node.isPropertyAssignment(prop) ? unwrapParens(prop.getInitializer()) : undefined;
    if (value) sites.push({ value, row: false });
  }
  return sites;
}

const valueText = (object: ObjectLiteralExpression, key: string): string | undefined => {
  const prop = object.getProperty(key);
  if (Node.isShorthandPropertyAssignment(prop)) return prop.getName();
  return Node.isPropertyAssignment(prop) ? prop.getInitializer()?.getText() : undefined;
};

const keyOf = (p: Node): string | undefined =>
  Node.isShorthandPropertyAssignment(p) ? p.getName() : propertyKey(p);

const isRangeSpread = (p: Node): boolean => {
  if (!Node.isSpreadAssignment(p)) return false;
  const type = p.getExpression().getType();
  return Boolean(type.getProperty("min") || type.getProperty("max"));
};

const lineIndent = (node: Node, at: number): string => {
  const text = node.getSourceFile().getFullText();
  const start = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
};

/** The object with `min`, `max` and `step` folded into `range` where the first of them stood, and a row's `label` dropped. */
function literalSlide(object: ObjectLiteralExpression, row: boolean, plan: Plan): void {
  const props = object.getProperties();
  const isRange = (p: Node) =>
    (RANGE_KEYS as readonly string[]).includes(keyOf(p) ?? "") || isRangeSpread(p);
  const isLabel = (p: Node) => row && keyOf(p) === "label";
  if (!props.some((p) => isRange(p) || isLabel(p))) return;
  const spread = props.some(isRangeSpread);
  const parts = spread
    ? props.filter(isRange).map((p) => {
        if (Node.isSpreadAssignment(p)) return `...${p.getExpression().getText()}`;
        const key = keyOf(p) ?? "";
        return `${key}: ${valueText(object, key)}`;
      })
    : [
        `min: ${valueText(object, "min") ?? "0"}`,
        `max: ${valueText(object, "max") ?? "100"}`,
        ...(valueText(object, "step") !== undefined ? [`step: ${valueText(object, "step")}`] : []),
      ];
  const out: string[] = [];
  let placed = false;
  for (const prop of props) {
    if (isLabel(prop)) continue;
    if (!isRange(prop)) out.push(prop.getText());
    else if (!placed) {
      out.push(`range: { ${parts.join(", ")} }`);
      placed = true;
    }
  }
  const multiline = object.getText().includes("\n");
  const inner = props[0] ? lineIndent(object, props[0].getStart()) : "";
  const text = multiline
    ? `{\n${inner}${out.join(`,\n${inner}`)},\n${lineIndent(object, object.getEnd() - 1)}}`
    : `{ ${out.join(", ")} }`;
  const labelled = props.some(isLabel);
  const note = spread ? SPREAD_BOUNDS : labelled ? LABEL_GONE : undefined;
  plan.edits.push({
    start: object.getStart(),
    end: object.getEnd(),
    text,
    ...(note ? { status: "check" as const, message: note } : { status: "done" as const }),
  });
}

function slideEdits(site: SlideSite, plan: Plan): void {
  const { value, row } = site;
  if (Node.isObjectLiteralExpression(value)) {
    literalSlide(value, row, plan);
    return;
  }
  const type = value.getType();
  if (type.getProperty("min") || type.getProperty("max")) {
    plan.held.push({
      start: value.getStart(),
      status: "fix",
      message: ruleWhy("C-gesture-shapes"),
    });
  }
}

function holdEdits(object: ObjectLiteralExpression, plan: Plan): void {
  const prop = object.getProperty("hold");
  const value = Node.isPropertyAssignment(prop) ? unwrapParens(prop.getInitializer()) : undefined;
  if (!value || !Node.isObjectLiteralExpression(value)) return;
  const hold = holdParts(value);
  if (!hold) {
    plan.held.push({ start: value.getStart(), status: "fix", message: HOLD_SHAPE });
    return;
  }
  plan.edits.push({
    start: value.getStart(),
    end: value.getEnd(),
    text: hold.action,
    ...(hold.delay
      ? { status: "check" as const, message: DELAY_GONE }
      : { status: "done" as const }),
  });
}

export const gestureShapes: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-gesture-shapes", () => {
      const plan = emptyPlan();
      const hooks = importedCalls(file, [SDK], "useWidgetGestures")
        .filter((call) => !feedsGesturesAttr(call))
        .flatMap((call) => configObject(call) ?? []);
      for (const site of slideSites(file, hooks)) slideEdits(site, plan);
      for (const object of hooks) holdEdits(object, plan);
      return plan;
    });
  },
};
