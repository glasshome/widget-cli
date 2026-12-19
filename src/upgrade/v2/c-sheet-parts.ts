import { type JsxElement, Node, type SourceFile } from "ts-morph";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrRange,
  attrsOf,
  hasSpread,
  type JsxTag,
  meaningfulChildren,
  tagText,
  tagsNamed,
} from "./jsx-tools";
import { localsOf, SDK } from "./sdk-kit";
import { UI_AND_SDK } from "./dialog-kit";
import { renameImported } from "./sdk-syntax";
import { type Edit, type Plan, renameTags, rewriteFile } from "./solid-edit";
import { reindent, columnOf, unwrapParens } from "./widget-kit";

const SPREAD =
  "This part has spread attributes the upgrade cannot rename. Use Sheet.Section, Sheet.Row and Sheet.Facts by hand.";
const UNKNOWN_ATTR = (name: string) =>
  `${name} is not a Sheet.Row prop. Move it by hand, or style a class of your own.`;
const ROWS_GONE =
  "PanelRows is gone. A Sheet.Section lays its rows out itself: put the rows in a Sheet.Section.";
const ENTITY_ROW_GONE = "PanelEntityRow is gone. Put the id in a Sheet.Section's rows.";

const PARTS = { PanelSection: "Section", PanelRow: "Row", PanelFacts: "Facts" } as const;
const ROW_ATTRS: Readonly<Record<string, string>> = {
  icon: "icon",
  name: "name",
  state: "state",
  tone: "tone",
  on: "active",
  slide: "slide",
  fill: "fill",
  onTap: "tap",
  onHold: "hold",
  trailing: "aside",
  "aria-label": "aria-label",
};

const named = (file: SourceFile, name: string): JsxTag[] =>
  tagsNamed(file, localsOf(file, UI_AND_SDK, name));

function falseLiteral(el: JsxTag, attr: string): boolean {
  const value = attrNamed(el, attr)?.getInitializer();
  const expr = value && Node.isJsxExpression(value) ? value.getExpression() : undefined;
  return expr !== undefined && expr.getText() === "false";
}

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

function rowAttrEdits(el: JsxTag): Edit[] {
  const edits: Edit[] = [];
  for (const attr of attrsOf(el)) {
    const name = attr.getNameNode().getText();
    if (name === "on" && falseLiteral(el, "on")) {
      edits.push({ ...attrRange(attr), text: "" });
    } else if (ROW_ATTRS[name] !== name) {
      const node = attr.getNameNode();
      edits.push({ start: node.getStart(), end: node.getEnd(), text: ROW_ATTRS[name] ?? name });
    }
  }
  return edits;
}

function partEdits(el: JsxTag, part: string, to: string, sheet: string, plan: Plan): void {
  if (hasSpread(el)) {
    plan.held.push({ start: el.getStart(), status: "fix", message: SPREAD });
    return;
  }
  const unknown = attrsOf(el).find(
    (a) => part === "PanelRow" && !(a.getNameNode().getText() in ROW_ATTRS),
  );
  if (unknown) {
    plan.held.push({
      start: unknown.getStart(),
      status: "fix",
      message: UNKNOWN_ATTR(unknown.getNameNode().getText()),
    });
    return;
  }
  plan.edits.push(...renameTags(el, `${sheet}.${to}`, "done"));
  if (part === "PanelRow") plan.edits.push(...rowAttrEdits(el));
}

export const sheetParts: RuleImpl = {
  source(file, ctx) {
    const hits = rewriteFile(ctx, file, "C-sheet-parts", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const [part, to] of Object.entries(PARTS)) {
        for (const el of named(file, part)) {
          const sheet = imports.local("Sheet", [SDK], SDK);
          if (sheet !== undefined) partEdits(el, part, to, sheet, plan);
        }
      }
      if (plan.edits.length) for (const name of Object.keys(PARTS)) imports.prune(UI_AND_SDK, name);
      return plan;
    });
    return [
      ...hits,
      ...renameImported(ctx, file, "C-sheet-parts", {
        from: "PanelFact",
        to: "SheetFact",
        modules: UI_AND_SDK,
      }),
    ];
  },
};

export function unwrapped(el: JsxTag): string | undefined {
  if (!Node.isJsxElement(el)) return "";
  const inner = el
    .getFullText()
    .slice(
      el.getOpeningElement().getEnd() - el.getFullStart(),
      el.getClosingElement().getStart() - el.getFullStart(),
    );
  if (!inner.includes("\n")) return inner.trim();
  return reindent(inner, columnOf(el).indent);
}

function itemId(param: string, text: string): boolean {
  return [`${param}().id`, `${param}.id`, `${param}()`, param].includes(text.replace(/\s+/g, ""));
}

interface RowList {
  list: string;
  within: boolean;
}

function singleFor(rows: JsxTag, file: SourceFile): JsxTag | undefined {
  const kids = meaningfulChildren(rows);
  const [only] = kids;
  if (kids.length !== 1 || !only) return undefined;
  const el = Node.isJsxElement(only) || Node.isJsxSelfClosingElement(only) ? only : undefined;
  if (!el || !localsOf(file, ["solid-js"], "For").includes(tagText(el))) return undefined;
  const own = attrsOf(el).every((a) => ["each", "keyed"].includes(a.getNameNode().getText()));
  return own ? el : undefined;
}

/** The single `For` of `PanelEntityRow`s a rows holder wraps: its list, the item parameter and the row. */
function forRows(
  rows: JsxTag,
  file: SourceFile,
): { list: Node; param: string; body: JsxTag } | undefined {
  const el = singleFor(rows, file);
  if (!el) return undefined;
  const each = attrNamed(el, "each")?.getInitializer();
  const list = each && Node.isJsxExpression(each) ? each.getExpression() : undefined;
  const [child] = meaningfulChildren(el);
  const expr = child && Node.isJsxExpression(child) ? child.getExpression() : undefined;
  if (!list || !expr || !Node.isArrowFunction(expr)) return undefined;
  const [param] = expr.getParameters();
  const body = unwrapParens(expr.getBody());
  if (!param || expr.getParameters().length !== 1 || !body || !Node.isJsxSelfClosingElement(body)) {
    return undefined;
  }
  return named(file, "PanelEntityRow").includes(body)
    ? { list, param: param.getName(), body }
    : undefined;
}

function listRows(rows: JsxTag, file: SourceFile): RowList | undefined {
  const found = forRows(rows, file);
  if (!found) return undefined;
  const { list, param, body } = found;
  const props = attrsOf(body);
  const id = attrNamed(body, "entityId")?.getInitializer();
  const value = id && Node.isJsxExpression(id) ? id.getExpression() : undefined;
  const within = attrNamed(body, "within");
  const extra = props.filter((a) => a !== within);
  if (extra.length !== 1 || props.length > 2 || !value || !itemId(param, value.getText()))
    return undefined;
  return { list: list.getText(), within: within !== undefined };
}

const WITHIN_GONE =
  "Rows say where they sit against the widget's name now, not the name you passed as within. Check the row names read right.";

function sectionOf(section: JsxElement, { list, within }: RowList): Edit {
  const open = section.getOpeningElement().getText().replace(/>\s*$/, "").trimEnd();
  return {
    start: section.getStart(),
    end: section.getEnd(),
    text: `${open} rows={${list}} />`,
    status: within ? "check" : "done",
    ...(within ? { message: WITHIN_GONE } : {}),
  };
}

function rowsWrapper(rows: JsxTag, file: SourceFile, isSection: SectionTest, plan: Plan): void {
  const parent = rows.getParent();
  if (!isSection(parent) || !Node.isJsxElement(parent)) {
    plan.held.push({ start: rows.getStart(), status: "fix", message: ROWS_GONE });
    return;
  }
  const found = listRows(rows, file);
  const alone = meaningfulChildren(parent).length === 1;
  if (found && alone && !attrNamed(parent, "rows")) {
    plan.edits.push(sectionOf(parent, found));
    return;
  }
  const inner = unwrapped(rows);
  if (inner !== undefined) {
    plan.edits.push({ start: rows.getStart(), end: rows.getEnd(), text: inner, status: "done" });
  }
}

function actionsWrapper(file: SourceFile, isSection: SectionTest, plan: Plan): void {
  for (const el of tagsNamed(file, ["div"])) {
    const cls = attrNamed(el, "class")?.getInitializer();
    const isActions =
      attrsOf(el).length === 1 &&
      cls &&
      Node.isStringLiteral(cls) &&
      cls.getLiteralText() === "glasshome-sheet-actions" &&
      isSection(el.getParent());
    const inner = isActions ? unwrapped(el) : undefined;
    if (inner !== undefined) {
      plan.edits.push({ start: el.getStart(), end: el.getEnd(), text: inner, status: "done" });
    }
  }
}

type SectionTest = (el: Node | undefined) => el is JsxTag & Node;

export const sectionRows: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-section-rows", (_file, imports: PlanImports) => {
      const plan: Plan = { edits: [], held: [] };
      const sheet = localsOf(file, [SDK], "Sheet")[0];
      const isSection = (el: Node | undefined): el is JsxTag & Node =>
        el !== undefined &&
        Node.isJsxElement(el) &&
        sheet !== undefined &&
        tagText(el) === `${sheet}.Section`;
      for (const rows of named(file, "PanelRows")) rowsWrapper(rows, file, isSection, plan);
      for (const section of tagsNamed(file, [`${sheet}.Section`])) {
        const found = Node.isJsxElement(section) ? listRows(section, file) : undefined;
        if (found && Node.isJsxElement(section) && !attrNamed(section, "rows")) {
          plan.edits.push(sectionOf(section, found));
        }
      }
      actionsWrapper(file, isSection, plan);
      for (const row of named(file, "PanelEntityRow")) {
        plan.held.push({ start: row.getStart(), status: "fix", message: ENTITY_ROW_GONE });
      }
      if (plan.edits.length) {
        imports.prune(UI_AND_SDK, "PanelRows");
        imports.prune(UI_AND_SDK, "PanelEntityRow");
        imports.prune(["solid-js"], "For");
      }
      return plan;
    });
  },
};
