import {
  type CallExpression,
  type Node as MorphNode,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { localReferences } from "./ast";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrsOf,
  attrValue,
  hasSpread,
  type JsxTag,
  meaningfulChildren,
  openingOf,
  tagsNamed,
} from "./jsx-tools";
import { importedCalls, localsOf, SDK, UI_MODULES } from "./sdk-kit";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";

const MODULES: readonly string[] = [SDK, ...UI_MODULES];
const emptyPlan = (): Plan => ({ edits: [], held: [] });

const uiTags = (file: SourceFile, name: string): JsxTag[] =>
  tagsNamed(file, localsOf(file, MODULES, name));

const CONTROLS = [
  "Slider",
  "Switch",
  "ColorDisc",
  "ColorSlider",
  "ColorWheel",
  "TemperatureBar",
] as const;
const OWN_PROPS = [
  "thumbColors",
  "fillTone",
  "itemComponent",
  "indeterminate",
  "getValueLabel",
  "class",
  "className",
  "style",
];

const isOwn = (el: JsxTag): boolean => OWN_PROPS.some((name) => attrNamed(el, name) !== undefined);

function ownSites(file: SourceFile): JsxTag[] {
  return [...CONTROLS, "Progress"].flatMap((name) => uiTags(file, name).filter(isOwn));
}

export const ownControl: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-own-control", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-own-control");
      for (const el of ownSites(file)) {
        plan.held.push({ start: el.getStart(), status: "fix", message });
      }
      return plan;
    });
  },
};

const HSB = /^%,\s*[^$]*\)$/;

function hsbArgs(
  value: MorphNode | undefined,
): { h: string; s: string; call: MorphNode } | undefined {
  if (!value || !Node.isCallExpression(value)) return undefined;
  if (!importedCalls(value.getSourceFile(), MODULES, "parseColor").includes(value)) {
    return undefined;
  }
  const [arg, extra] = value.getArguments();
  if (extra || !arg || !Node.isTemplateExpression(arg)) return undefined;
  const head = arg.getHead().getLiteralText();
  const spans = arg.getTemplateSpans();
  const [first, second] = spans;
  if (head !== "hsb(" || spans.length !== 2 || !first || !second) {
    return undefined;
  }
  if (
    first.getLiteral().getLiteralText() !== ", " ||
    !HSB.test(second.getLiteral().getLiteralText())
  ) {
    return undefined;
  }
  return { h: first.getExpression().getText(), s: second.getExpression().getText(), call: value };
}

const CHANNELS: Record<string, string> = { hue: "h", saturation: "s" };

function handlerEdits(attr: MorphNode | undefined): Edit[] | undefined {
  if (!attr || !Node.isJsxAttribute(attr)) return [];
  const value = attrValue(attr);
  if (!value || !Node.isArrowFunction(value)) return undefined;
  const [param] = value.getParameters();
  if (!param) return [];
  const name = param.getNameNode();
  if (!Node.isIdentifier(name)) return undefined;
  const edits: Edit[] = [];
  const reads = value
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((id) => id.getText() === name.getText() && id !== name);
  for (const read of reads) {
    const edit = channelEdit(read, name.getText());
    if (!edit) return undefined;
    edits.push(edit);
  }
  return edits;
}

function channelEdit(read: MorphNode, local: string): Edit | undefined {
  const access = read.getParent();
  const call = access?.getParent();
  if (
    !Node.isPropertyAccessExpression(access) ||
    access.getName() !== "getChannelValue" ||
    !Node.isCallExpression(call)
  ) {
    return undefined;
  }
  const [channel, extra] = call.getArguments();
  const target =
    channel && Node.isStringLiteral(channel) ? CHANNELS[channel.getLiteralText()] : undefined;
  if (extra || !target) return undefined;
  return { start: call.getStart(), end: call.getEnd(), text: `${local}.${target}` };
}

const COLOR_READS = new Set(["toString", "toFormat", "toHexInt"]);

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

function discPlan(el: JsxTag, inDisc: MorphNode[], plan: Plan, imports: PlanImports): void {
  const valueAttr = attrNamed(el, "value");
  const value = valueAttr ? attrValue(valueAttr) : undefined;
  if (!valueAttr || !value) return;
  if (Node.isCallExpression(value)) inDisc.push(value);
  const parsed = hsbArgs(value);
  const handlers = ["onChange", "onChangeEnd"].map((n) => handlerEdits(attrNamed(el, n)));
  if (!parsed || handlers.some((h) => h === undefined)) {
    plan.held.push({ start: el.getStart(), status: "fix", message: ruleWhy("C-color-value") });
    return;
  }
  plan.edits.push({
    start: valueAttr.getStart(),
    end: valueAttr.getEnd(),
    text: `value={{ h: ${parsed.h}, s: ${parsed.s} }}`,
    status: "done",
  });
  for (const list of handlers) plan.edits.push(...(list ?? []));
  imports.prune(MODULES, "parseColor");
}

function looseColorReads(call: CallExpression, plan: Plan, message: string): void {
  const decl = call.getParent();
  const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
  if (!name || !Node.isIdentifier(name)) return;
  for (const ref of localReferences(name)) {
    const access = ref.getParent();
    if (Node.isPropertyAccessExpression(access) && COLOR_READS.has(access.getName())) {
      plan.held.push({ start: access.getStart(), status: "fix", message });
    }
  }
}

export const colorValue: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-color-value", (_file, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-color-value");
      const inDisc: MorphNode[] = [];
      for (const el of uiTags(file, "ColorDisc")) discPlan(el, inDisc, plan, imports);
      for (const call of importedCalls(file, MODULES, "parseColor")) {
        if (inDisc.includes(call)) continue;
        const [arg] = call.getArguments();
        const known = arg && Node.isTemplateExpression(arg) && hsbArgs(call) !== undefined;
        if (!known) plan.held.push({ start: call.getStart(), status: "fix", message });
        looseColorReads(call, plan, message);
      }
      return plan;
    });
  },
};

function unsafeTarget(el: JsxTag, allowed: readonly string[]): boolean {
  return (
    hasSpread(el) || attrsOf(el).some((attr) => !allowed.includes(attr.getNameNode().getText()))
  );
}

function attrTexts(el: JsxTag): Map<string, string> {
  return new Map(attrsOf(el).map((attr) => [attr.getNameNode().getText(), attr.getText()]));
}

function chipPlan(el: JsxTag, name: string, lead: string, plan: Plan, imports: PlanImports) {
  const allowed = name === "Badge" ? ["tone"] : [];
  if (unsafeTarget(el, allowed)) {
    plan.held.push({
      start: el.getStart(),
      status: "fix",
      message: "Widget.Chip takes icon and tone and children. Draw this one by hand.",
    });
    return;
  }
  const widget = imports.local("Widget", [SDK], SDK);
  if (widget === undefined) return;
  const tag = `${widget}.Chip`;
  const open = openingOf(el).getTagNameNode();
  const text = attrNamed(el, "tone") || !lead ? tag : `${tag}${lead}`;
  plan.edits.push({ start: open.getStart(), end: open.getEnd(), text, status: "done" });
  if (Node.isJsxElement(el)) {
    const close = el.getClosingElement().getTagNameNode();
    plan.edits.push({ start: close.getStart(), end: close.getEnd(), text: tag });
  }
  imports.prune(MODULES, name);
}

export const chipRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-chip", (_file, imports) => {
      const plan = emptyPlan();
      const own = new Set<JsxTag>(ownSites(file));
      for (const [name, lead] of [
        ["Badge", ' tone="var(--primary)"'],
        ["CountPill", ""],
      ] as const) {
        for (const el of uiTags(file, name)) {
          if (!own.has(el)) chipPlan(el, name, lead, plan, imports);
        }
      }
      return plan;
    });
  },
};

const NUMBER = /^-?\d+(?:\.\d+)?$/;

function numeric(el: JsxTag, name: string): string | undefined {
  const attr = attrNamed(el, name);
  const value = attr ? attrValue(attr) : undefined;
  return value && NUMBER.test(value.getText()) ? value.getText() : undefined;
}

function meterParts(el: JsxTag, range: string | undefined): string[] {
  const texts = attrTexts(el);
  let placed = false;
  const parts: string[] = [];
  for (const attr of attrsOf(el)) {
    const key = attr.getNameNode().getText();
    if (key === "minValue" || key === "maxValue") {
      if (!placed && range) parts.push(range);
      placed = true;
    } else parts.push(texts.get(key) ?? "");
  }
  return parts;
}

function meterPlan(el: JsxTag, plan: Plan, imports: PlanImports): void {
  const min = numeric(el, "minValue");
  const max = numeric(el, "maxValue");
  const ranged = [attrNamed(el, "minValue"), attrNamed(el, "maxValue")].filter(Boolean);
  const bad =
    unsafeTarget(el, ["value", "minValue", "maxValue", "tone"]) ||
    meaningfulChildren(el).length > 0 ||
    (attrNamed(el, "minValue") !== undefined && min === undefined) ||
    (attrNamed(el, "maxValue") !== undefined && max === undefined);
  if (bad) {
    plan.held.push({
      start: el.getStart(),
      status: "fix",
      message: "Widget.Meter takes value, range and tone. Draw this one by hand.",
    });
    return;
  }
  const widget = imports.local("Widget", [SDK], SDK);
  if (widget === undefined) return;
  const range = ranged.length ? `range={{ min: ${min ?? "0"}, max: ${max ?? "100"} }}` : undefined;
  plan.edits.push({
    start: el.getStart(),
    end: el.getEnd(),
    text: [`<${widget}.Meter`, ...meterParts(el, range), "/>"].join(" "),
    status: "done",
  });
  imports.prune(MODULES, "Progress");
}

export const meterRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-meter", (_file, imports) => {
      const plan = emptyPlan();
      const own = new Set<JsxTag>(ownSites(file));
      for (const el of uiTags(file, "Progress")) {
        if (!own.has(el)) meterPlan(el, plan, imports);
      }
      return plan;
    });
  },
};

const STEP = /^\(\s*(\w+)\.value\(\)\s*\?\?\s*0\s*\)\s*\+\s*(\w+)\s*\*\s*(\d+(?:\.\d+)?)$/;

function commandBindings(file: SourceFile): Map<string, string> {
  const found = new Map<string, string>();
  for (const call of importedCalls(file, [SDK], "useEntityCommand")) {
    const decl = call.getParent();
    const [, word] = call.getArguments();
    if (Node.isVariableDeclaration(decl) && word && Node.isStringLiteral(word)) {
      found.set(decl.getName(), word.getLiteralText());
    }
  }
  return found;
}

function singleExpression(body: MorphNode): MorphNode | undefined {
  if (!Node.isBlock(body)) return body;
  const [only, more] = body.getStatements();
  return !only || more || !Node.isExpressionStatement(only) ? undefined : only.getExpression();
}

function stepCommand(
  el: JsxTag,
  commands: Map<string, string>,
): { attrs: string; exact: boolean } | undefined {
  const label = attrNamed(el, "label");
  const step = attrNamed(el, "onStep");
  if (!label || !step || unsafeTarget(el, ["label", "onStep"])) return undefined;
  const fn = attrValue(step);
  if (!fn || !Node.isArrowFunction(fn)) return undefined;
  const [param, extra] = fn.getParameters();
  const body = singleExpression(fn.getBody());
  if (!param || extra || !body || !Node.isCallExpression(body)) return undefined;
  const callee = body.getExpression();
  const [arg, rest] = body.getArguments();
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "run" || !arg || rest) {
    return undefined;
  }
  const target = callee.getExpression().getText();
  const match = STEP.exec(arg.getText());
  if (!commands.has(target) || !match || match[1] !== target || match[2] !== param.getName()) {
    return undefined;
  }
  return { attrs: `command={${target}} ${label.getText()}`, exact: match[3] === "0.5" };
}

export const stepperRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-stepper", (_file, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-stepper");
      const commands = commandBindings(file);
      const widgets = localsOf(file, [SDK], "Widget").map((w) => `${w}.Stepper`);
      const flat = localsOf(file, [SDK], "WidgetStepper");
      for (const el of tagsNamed(file, [...widgets, ...flat])) {
        const step = stepCommand(el, commands);
        const widget = step === undefined ? undefined : imports.local("Widget", [SDK], SDK);
        if (step === undefined || widget === undefined) {
          plan.held.push({ start: el.getStart(), status: "fix", message });
          continue;
        }
        plan.edits.push({
          start: el.getStart(),
          end: el.getEnd(),
          text: `<${widget}.Control ${step.attrs} />`,
          status: step.exact ? "done" : "check",
          ...(step.exact
            ? {}
            : {
                message:
                  "Widget.Control steps by the command's own step; check it matches your multiplier.",
              }),
        });
        imports.prune([SDK], "WidgetStepper");
      }
      return plan;
    });
  },
};

const DEFAULT_WORD: Record<(typeof CONTROLS)[number], string> = {
  Slider: "level",
  Switch: "power",
  ColorDisc: "color",
  ColorSlider: "color",
  ColorWheel: "color",
  TemperatureBar: "colorTemp",
};

function commandWord(el: JsxTag, fallback: string, commands: Map<string, string>): string {
  for (const id of el.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (id.getName() !== "run") continue;
    const word = commands.get(id.getExpression().getText());
    if (word) return word;
  }
  return fallback;
}

export const controlRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-control", () => {
      const plan = emptyPlan();
      const commands = commandBindings(file);
      const own = new Set<JsxTag>(ownSites(file));
      for (const name of CONTROLS) {
        for (const el of uiTags(file, name)) {
          if (own.has(el)) continue;
          const word = commandWord(el, DEFAULT_WORD[name], commands);
          const face =
            word === "color"
              ? ""
              : ` or <Widget.Control command={${word}} label /> on the face${word === "colorTemp" ? " (it draws a stepper there, not a bar)" : ""}`;
          plan.held.push({
            start: el.getStart(),
            status: "fix",
            message: `Use <Sheet.Control command={${word}} label /> in a sheet${face}, with ${word} = useEntityCommand(target, "${word}"); for your own value, <Widget.Control label value onChange onCommit range />.`,
          });
        }
      }
      return plan;
    });
  },
};

function listRule(rule: "C-input" | "C-label", names: readonly string[]): RuleImpl {
  return {
    source(file, ctx) {
      return rewriteFile(ctx, file, rule, () => {
        const plan = emptyPlan();
        const message = ruleWhy(rule);
        for (const name of names) {
          for (const el of uiTags(file, name)) {
            plan.held.push({ start: el.getStart(), status: "fix", message });
          }
        }
        return plan;
      });
    },
  };
}

export const inputRule = listRule("C-input", ["Input"]);
export const labelRule = listRule("C-label", ["Label"]);

const CAROUSEL_PARTS = [
  "CarouselContent",
  "CarouselItem",
  "CarouselDots",
  "CarouselNext",
  "CarouselPrevious",
];

export const slidesRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-slides", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-slides");
      const roots = uiTags(file, "Carousel");
      for (const el of roots) plan.held.push({ start: el.getStart(), status: "fix", message });
      for (const part of CAROUSEL_PARTS) {
        for (const el of uiTags(file, part)) {
          if (roots.some((root) => root.containsRange(el.getPos(), el.getEnd()))) continue;
          plan.held.push({ start: el.getStart(), status: "fix", message });
        }
      }
      return plan;
    });
  },
};
