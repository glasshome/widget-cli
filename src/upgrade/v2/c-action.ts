import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { UI_AND_SDK } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrsOf,
  hasSpread,
  type JsxTag,
  meaningfulChildren,
  soleChild,
  stringValue,
  tagsNamed,
} from "./jsx-tools";
import { unwrapped } from "./c-sheet-parts";
import { localsOf, SDK } from "./sdk-kit";
import { type Plan, rewriteFile } from "./solid-edit";
import { asOperand } from "./solid-kit";
import { unwrapParens } from "./widget-kit";

const GENERIC = "[{ value, label, icon?, swatch? }]";
const CHOICE = (options: string) =>
  `Use <Widget.Choice label options={${options}} value onChange />; pair it with <Show> for panes.`;
const ACTION_HELD = "Use Widget.Action, or Widget.Choice to pick one of several.";
const PRESSED = "Widget.Action active shows the pressed state.";
const TEXT = "Widget.Action draws your text as its label in the SDK look.";

const named = (file: SourceFile, name: string): JsxTag[] =>
  tagsNamed(file, localsOf(file, UI_AND_SDK, name));

function toggleOptions(el: JsxTag, file: SourceFile): string | undefined {
  const items = new Set(named(file, "ToggleGroupItem"));
  const found = el
    .getDescendants()
    .filter(
      (d): d is JsxTag => (Node.isJsxElement(d) || Node.isJsxSelfClosingElement(d)) && items.has(d),
    );
  if (!found.length) return undefined;
  const rows: string[] = [];
  for (const item of found) {
    const value = attrNamed(item, "value");
    const label = soleChild(item);
    const raw = value?.getInitializer();
    if (!value || !raw || !label || attrsOf(item).length !== 1) return undefined;
    const literal = stringValue(value);
    const text =
      literal === undefined ? raw.getText().replace(/^\{|\}$/g, "") : JSON.stringify(literal);
    rows.push(`{ value: ${text}, label: ${label.expr ? label.text : JSON.stringify(label.text)} }`);
  }
  return `[${rows.join(", ")}]`;
}

function selectOptions(el: JsxTag): string | undefined {
  const options = attrNamed(el, "options")?.getInitializer();
  const list = options && Node.isJsxExpression(options) ? options.getExpression() : undefined;
  const item = attrNamed(el, "itemComponent")?.getInitializer();
  const fn = item && Node.isJsxExpression(item) ? unwrapParens(item.getExpression()) : undefined;
  if (!list || !fn || !Node.isArrowFunction(fn)) return undefined;
  const [param] = fn.getParameters();
  const label = fn
    .getDescendantsOfKind(SyntaxKind.JsxExpression)
    .map((e) => e.getExpression()?.getText() ?? "")
    .find((text) => param !== undefined && text.includes(`${param.getName()}.item.rawValue`));
  if (!param || !label) return undefined;
  const mapped = label.split(`${param.getName()}.item.rawValue`).join("value");
  return `${asOperand(list)}.map((value) => ({ value, label: ${mapped} }))`;
}

function swatchOptions(el: JsxTag): string | undefined {
  const colors = attrNamed(el, "colors")?.getInitializer();
  const list = colors && Node.isJsxExpression(colors) ? colors.getExpression() : undefined;
  return list ? `${asOperand(list)}.map((css) => ({ value: css, label, swatch: css }))` : undefined;
}

const PICKERS = ["ToggleGroup", "Select", "SwatchPicker", "Tabs"] as const;

const OPTIONS: Record<
  (typeof PICKERS)[number],
  (el: JsxTag, file: SourceFile) => string | undefined
> = {
  ToggleGroup: (el, file) => toggleOptions(el, file),
  Select: (el) => selectOptions(el),
  SwatchPicker: (el) => swatchOptions(el),
  Tabs: () => undefined,
};

export const choiceRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-choice", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const picker of PICKERS) {
        for (const el of named(file, picker)) {
          const filled = OPTIONS[picker](el, file);
          plan.held.push({
            start: el.getStart(),
            status: "fix",
            message: CHOICE(filled ?? GENERIC),
          });
        }
      }
      return plan;
    });
  },
};

const hasKind = (el: JsxTag, text: string) => stringValue(attrNamed(el, "class") as never) === text;

interface Made {
  text: string;
  status: "done" | "check";
  message?: string;
}

function iconOf(el: JsxTag, file: SourceFile): string | undefined {
  const [only] = meaningfulChildren(el);
  if (meaningfulChildren(el).length !== 1 || !only) return undefined;
  if (!Node.isJsxSelfClosingElement(only)) return undefined;
  const icons = new Set(tagsNamed(file, localsOf(file, [...UI_AND_SDK], "Icon")));
  const props = attrsOf(only);
  const icon = attrNamed(only, "icon");
  return icons.has(only) && props.length === 1 && icon ? icon.getText() : undefined;
}

function plainAttrs(el: JsxTag, allowed: readonly string[]): boolean {
  return (
    !hasSpread(el) &&
    attrsOf(el).every((a) => {
      const name = a.getNameNode().getText();
      if (!allowed.includes(name)) return false;
      if (name === "variant") return stringValue(a) === "outline";
      if (name === "size") return stringValue(a) === "icon";
      if (name === "class") return hasKind(el, "glasshome-widget-control");
      return true;
    })
  );
}

function expressionOf(el: JsxTag, name: string): Node | undefined {
  const init = attrNamed(el, name)?.getInitializer();
  const expr = init && Node.isJsxExpression(init) ? unwrapParens(init.getExpression()) : undefined;
  if (!expr) return undefined;
  const isFn = Node.isArrowFunction(expr) || Node.isFunctionExpression(expr);
  return isFn && expr.getParameters().length ? undefined : expr;
}

function keep(el: JsxTag, names: readonly string[]): string {
  return names
    .map((name) => attrNamed(el, name)?.getText())
    .filter((t): t is string => t !== undefined)
    .map((t) => ` ${t}`)
    .join("");
}

function madeFromButton(el: JsxTag, file: SourceFile, action: string): Made | undefined {
  if (!plainAttrs(el, ["variant", "size", "class", "onClick", "disabled", "aria-label", "type"])) {
    return undefined;
  }
  const run = expressionOf(el, "onClick");
  if (!run) return undefined;
  const icon = iconOf(el, file);
  const text = soleChild(el);
  const rest = keep(el, ["aria-label", "disabled"]);
  if (icon && stringValue(attrNamed(el, "size") as never) !== undefined) {
    return {
      text: `<${action} ${icon}${rest} run={${run.getText()}} />`,
      status: "done",
    };
  }
  if (icon) return { text: `<${action} ${icon}${rest} run={${run.getText()}} />`, status: "done" };
  if (!text || attrNamed(el, "size")) return undefined;
  const label = text.expr ? `{${text.text}}` : text.text;
  return {
    text: `<${action}${rest} run={${run.getText()}}>${label}</${action}>`,
    status: "check",
    message: TEXT,
  };
}

function madeFromToggle(el: JsxTag, file: SourceFile, action: string): Made | undefined {
  if (!plainAttrs(el, ["pressed", "onChange", "aria-label", "disabled"])) return undefined;
  const pressed = expressionOf(el, "pressed");
  const change = expressionOf(el, "onChange");
  const icon = iconOf(el, file);
  if (!pressed || !change || !icon || Node.isArrowFunction(change)) return undefined;
  const rest = keep(el, ["aria-label", "disabled"]);
  return {
    text: `<${action} ${icon}${rest} active={${pressed.getText()}} run={() => ${asOperand(change)}(!${asOperand(pressed)})} />`,
    status: "check",
    message: PRESSED,
  };
}

function unwrapGroups(file: SourceFile, plan: Plan): void {
  for (const group of named(file, "ButtonGroup")) {
    const ok =
      !hasSpread(group) &&
      attrsOf(group).every((a) => a.getNameNode().getText() === "class") &&
      (attrsOf(group).length === 0 || hasKind(group, "glasshome-widget-stepper"));
    if (!ok || !Node.isJsxElement(group)) {
      plan.held.push({ start: group.getStart(), status: "fix", message: ACTION_HELD });
      continue;
    }
    plan.edits.push({
      start: group.getStart(),
      end: group.getEnd(),
      text: unwrapped(group) ?? "",
      status: "done",
    });
  }
}

export const actionRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-action", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const widget = (): string | undefined => imports.local("Widget", [SDK], SDK);
      unwrapGroups(file, plan);
      for (const [name, make] of [
        ["Button", madeFromButton],
        ["Toggle", madeFromToggle],
      ] as const) {
        for (const el of named(file, name)) {
          const local = widget();
          const made = local === undefined ? undefined : make(el, file, `${local}.Action`);
          if (!made) {
            plan.held.push({ start: el.getStart(), status: "fix", message: ACTION_HELD });
            continue;
          }
          plan.edits.push({
            start: el.getStart(),
            end: el.getEnd(),
            text: made.text,
            status: made.status,
            ...(made.message ? { message: made.message } : {}),
          });
        }
      }
      if (plan.edits.length)
        for (const name of ["Button", "ButtonGroup", "Toggle", "Icon"])
          imports.prune(UI_AND_SDK, name);
      return plan;
    });
  },
};

const PART = /glasshome-(?:widget|sheet)-[\w-]+/;
const PART_CLASS =
  "Part class names leave the contract in SDK 2. Style a class of your own: Widget.Head, Hero, Backdrop and Layer take `class`, the Hero's value takes `valueClass`, and Widget.Controls takes `wide` and `keep` for its row.";

function cssLines(text: string): number[] {
  return text.split("\n").flatMap((line, index) => (PART.test(line) ? [index + 1] : []));
}

export const widgetCss: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-css", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const lit of [
        ...file.getDescendantsOfKind(SyntaxKind.StringLiteral),
        ...file.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
      ]) {
        if (!PART.test(lit.getLiteralText())) continue;
        const attr = lit.getFirstAncestorByKind(SyntaxKind.JsxAttribute);
        const name = attr?.getNameNode().getText();
        if (name === "class" || name === "className" || name === "classList") {
          plan.held.push({ start: lit.getStart(), status: "fix", message: PART_CLASS });
        }
      }
      return plan;
    });
  },
  project(_root, ctx) {
    return listCss(ctx.root).flatMap((path) =>
      cssLines(ctx.read(path) ?? "").map((line) => ({
        rule: "C-widget-css" as const,
        file: path,
        line,
        status: "fix" as const,
        message: PART_CLASS,
      })),
    );
  },
};

function listCss(root: string): string[] {
  const glob = new Bun.Glob("src/**/*.css");
  return [...glob.scanSync({ cwd: root })].filter((p) => !p.includes("node_modules")).sort();
}
