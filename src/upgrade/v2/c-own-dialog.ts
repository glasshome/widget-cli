import { Node, type SourceFile } from "ts-morph";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrValue,
  childAsValue,
  isJsxValue,
  type JsxTag,
  meaningfulChildren,
  soleChild,
  stringValue,
  tagsNamed,
  tagText,
} from "./jsx-tools";
import { localsOf } from "./sdk-kit";
import { rewriteFile } from "./solid-edit";

import { UI_AND_SDK } from "./dialog-kit";

const MAX_MD = /(?:^|\s)!?max-w-md(?:\s|$)/;
const WIDE = /(?:^|\s)!?(?:max-w-(?:lg|xl|[2-9]xl|full|screen)|w-screen)(?:\s|$)/;

function classSize(content: JsxTag): string | undefined {
  const attr = attrNamed(content, "class") ?? attrNamed(content, "className");
  const text = attr ? stringValue(attr) : undefined;
  if (text === undefined) return undefined;
  if (WIDE.test(text)) return "full";
  return MAX_MD.test(text) ? "md" : undefined;
}

function labelOf(el: JsxTag): string | undefined {
  const child = soleChild(el);
  return child ? childAsValue(child) : undefined;
}

function textAttr(el: JsxTag, ...names: string[]): string | undefined {
  for (const name of names) {
    const attr = attrNamed(el, name);
    const value = attr ? attrValue(attr) : undefined;
    if (value)
      return Node.isStringLiteral(value) ? JSON.stringify(value.getLiteralText()) : value.getText();
  }
  return undefined;
}

function closerOf(dialog: JsxTag): string | undefined {
  const attr = attrNamed(dialog, "onOpenChange");
  const value = attr ? attrValue(attr) : undefined;
  return value && Node.isIdentifier(value) ? value.getText() : undefined;
}

function runOf(button: JsxTag, closer: string | undefined): string {
  const attr = attrNamed(button, "onClick");
  const value = attr ? attrValue(attr) : undefined;
  if (!value) return "() => {}";
  if (Node.isArrowFunction(value)) {
    const body = value.getBody();
    if (
      Node.isCallExpression(body) &&
      closer !== undefined &&
      body.getExpression().getText() === closer &&
      body
        .getArguments()
        .map((a) => a.getText())
        .join() === "false"
    ) {
      return "() => {}";
    }
  }
  return value.getText();
}

function pageText(file: SourceFile, dialog: JsxTag): string {
  const within = (names: string[]) => {
    const locals = names.flatMap((name) => localsOf(file, UI_AND_SDK, name));
    return tagsNamed(file, locals).filter((el) => dialog.containsRange(el.getPos(), el.getEnd()));
  };
  const [content] = within(["ResponsiveDialogContent"]);
  const [titleEl] = within(["ResponsiveDialogTitle"]);
  const [lineEl] = within(["ResponsiveDialogDescription"]);
  const [footer] = within(["ResponsiveDialogFooter"]);
  const title =
    (titleEl ? labelOf(titleEl) : undefined) ??
    (content ? textAttr(content, "ariaLabel", "aria-label") : undefined);
  if (!content || title === undefined) {
    return "Open a page from the tap: widget.openSheet({ title, line, actions: [{ label, run }], view: () => <Form /> }).";
  }
  const fields = [`title: ${title}`];
  const line = lineEl ? labelOf(lineEl) : undefined;
  if (line) fields.push(`line: ${line}`);
  const size = classSize(content);
  if (size) fields.push(`size: "${size}"`);
  const closer = closerOf(dialog);
  const buttons = footer
    ? tagsNamed(file, localsOf(file, UI_AND_SDK, "Button")).filter((b) =>
        footer.containsRange(b.getPos(), b.getEnd()),
      )
    : [];
  if (buttons.length) {
    const actions = buttons.map(
      (b) => `{ label: ${labelOf(b) ?? '""'}, run: ${runOf(b, closer)} }`,
    );
    fields.push(`actions: [${actions.join(", ")}]`);
  }
  const rest = remaining(file, content);
  if (rest) fields.push(`view: () => ${rest}`);
  const lead = rest ? "Open a page from the tap" : "Open a confirm from the tap";
  const loud = buttons.filter((b) => /destructive|danger/i.test(textAttr(b, "variant") ?? ""));
  const tone = loud.length
    ? ` SheetAction has no danger tone yet, so the destructive look of ${loud.map((b) => labelOf(b) ?? "a button").join(", ")} is dropped.`
    : "";
  return `${lead}: widget.openSheet({ ${fields.join(", ")} }).${tone}`;
}

function remaining(file: SourceFile, content: JsxTag): string | undefined {
  const hidden = ["ResponsiveDialogHeader", "ResponsiveDialogFooter"].flatMap((name) =>
    localsOf(file, UI_AND_SDK, name),
  );
  const bodies = localsOf(file, UI_AND_SDK, "ResponsiveDialogBody");
  const nodes = meaningfulChildren(content).flatMap((child): Node[] => {
    if (Node.isJsxElement(child) || Node.isJsxSelfClosingElement(child)) {
      const tag = tagText(child);
      if (hidden.includes(tag)) return [];
      if (bodies.includes(tag)) return meaningfulChildren(child);
    }
    return [child];
  });
  const [first] = nodes;
  const last = nodes.at(-1);
  if (!first || !last) return undefined;
  if (nodes.length === 1) {
    if (Node.isJsxExpression(first)) return first.getExpression()?.getText();
    if (isJsxValue(first)) return first.getText();
  }
  const text = file.getFullText().slice(first.getStart(), last.getEnd());
  return `<>${text}</>`;
}

export const ownDialog: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-own-dialog", () => {
      const plan = emptyPlan();
      for (const dialog of tagsNamed(file, localsOf(file, UI_AND_SDK, "ResponsiveDialog"))) {
        plan.held.push({
          start: dialog.getStart(),
          status: "fix",
          message: pageText(file, dialog),
        });
      }
      return plan;
    });
  },
};
