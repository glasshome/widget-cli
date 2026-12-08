import {
  type JsxAttribute,
  type JsxSpreadAttribute,
  Node,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import { debugMemoOf } from "./debug-memo";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrRange,
  attrValue,
  isJsxValue,
  type JsxTag,
  openingOf,
  stringValue,
  tagsNamed,
} from "./jsx-tools";
import { localsOf, SDK } from "./sdk-kit";
import { lineRange } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";

import { dialogTags, UI_AND_SDK } from "./dialog-kit";

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

function dropBagDeclaration(
  file: SourceFile,
  decl: VariableDeclaration,
  keys: readonly string[],
  imports: PlanImports,
  plan: Plan,
): void {
  const name = decl.getName();
  const statement = decl.getVariableStatement();
  const reads = file
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((id) => id.getText() === name && id !== decl.getNameNode());
  const onlySpreads = reads.every((id) => {
    const parent = id.getParent();
    return (
      Node.isJsxSpreadAttribute(parent) &&
      dialogTags(file).some((tag) => openingOf(tag) === parent.getParent()?.getParent())
    );
  });
  if (statement && statement.getDeclarations().length === 1 && onlySpreads) {
    const { start, end } = lineRange(statement);
    plan.edits.push({ start, end, text: "" });
    for (const key of keys) imports.prune(UI_AND_SDK, key);
  }
}

function bagSpread(
  file: SourceFile,
  spread: JsxSpreadAttribute,
  message: string,
  imports: PlanImports,
  plan: Plan,
): void {
  const expr = spread.getExpression();
  if (!Node.isIdentifier(expr)) return;
  const name = expr.getText();
  const range = attrRange(spread);
  const decl = file.getVariableDeclaration(name);
  if (decl) {
    const keys = bagKeys(file, decl.getInitializer());
    if (!keys) return;
    plan.edits.push({ ...range, text: "", status: "done" });
    dropBagDeclaration(file, decl, keys, imports, plan);
    return;
  }
  const spec = file
    .getImportDeclarations()
    .filter((d) => d.getModuleSpecifierValue().startsWith("."))
    .flatMap((d) => d.getNamedImports())
    .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name);
  if (!spec) return;
  plan.edits.push({ ...range, text: "", status: "check", message });
  imports.prune([spec.getImportDeclaration().getModuleSpecifierValue()], spec.getName());
}

export const dialogBag: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-bag", (_file, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-dialog-bag");
      for (const el of dialogTags(file)) {
        for (const spread of openingOf(el).getAttributes().filter(Node.isJsxSpreadAttribute)) {
          bagSpread(file, spread, message, imports, plan);
        }
      }
      return plan;
    });
  },
};

function bagKeys(file: SourceFile, init: Node | undefined): string[] | undefined {
  let object = init;
  while (object && (Node.isAsExpression(object) || Node.isParenthesizedExpression(object))) {
    object = object.getExpression();
  }
  if (!object || !Node.isObjectLiteralExpression(object)) return undefined;
  const props = object.getProperties();
  if (!props.length || !props.every(Node.isShorthandPropertyAssignment)) return undefined;
  const keys = props.map((p) => p.getName());
  const imported = keys.every((key) => {
    const local = file.getLocal(key);
    return local?.getDeclarations().every((d) => {
      if (!Node.isImportSpecifier(d)) return false;
      return UI_AND_SDK.includes(d.getImportDeclaration().getModuleSpecifierValue());
    });
  });
  return imported ? keys : undefined;
}

const WIDE_WIDTH = /^(?:[4-9]xl|full|screen)$/;

export const dialogSize: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-size", () => {
      const plan = emptyPlan();
      for (const el of dialogTags(file)) {
        for (const name of ["maxWidth", "size"]) {
          const attr = attrNamed(el, name);
          if (!attr) continue;
          const value = stringValue(attr);
          if (value === undefined) {
            plan.edits.push({
              ...attrRange(attr),
              text: "",
              status: "check",
              message: ruleWhy("C-dialog-size"),
            });
            continue;
          }
          const wide = name === "maxWidth" && WIDE_WIDTH.test(value);
          if (wide && !attrNamed(el, "sheetSize")) {
            plan.edits.push({
              start: attr.getStart(),
              end: attr.getEnd(),
              text: 'sheetSize="full"',
              status: "done",
            });
          } else {
            plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
          }
        }
      }
      return plan;
    });
  },
};

function savesItself(attr: Node | undefined): boolean {
  const value = attr && Node.isJsxAttribute(attr) ? attrValue(attr) : undefined;
  if (!value || !Node.isArrowFunction(value)) return false;
  const [param, extra] = value.getParameters();
  if (!param || extra || !Node.isIdentifier(param.getNameNode())) return false;
  let body: Node | undefined = value.getBody();
  if (Node.isBlock(body)) {
    const [only, more] = body.getStatements();
    body = more || !only || !Node.isExpressionStatement(only) ? undefined : only.getExpression();
  }
  if (!body || !Node.isCallExpression(body)) return false;
  const callee = body.getExpression();
  const [arg, rest] = body.getArguments();
  return (
    Node.isPropertyAccessExpression(callee) &&
    callee.getName() === "updateConfig" &&
    !rest &&
    arg?.getText() === param.getName()
  );
}

export const dialogSettings: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-settings", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-dialog-settings");
      for (const el of dialogTags(file)) {
        const save = attrNamed(el, "onConfigSave");
        const dead = ["configSchema", "config"].flatMap((name) => attrNamed(el, name) ?? []);
        if (!save && !dead.length) continue;
        const done = save === undefined || savesItself(save);
        for (const attr of dead) plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
        if (save) {
          plan.edits.push({
            ...attrRange(save),
            text: "",
            status: done ? "done" : "check",
            ...(done ? {} : { message }),
          });
        }
      }
      return plan;
    });
  },
};

const OTHER_CONTENT = [
  "editContent",
  "debugContent",
  "onSave",
  "hasUnsavedChanges",
  "onDelete",
  "tabs",
  "headerActions",
  "defaultTab",
];

function asChild(node: Node): string {
  return isJsxValue(node) ? node.getText() : `{${node.getText()}}`;
}

const SHEET_NOTE =
  "The sheet draws only what the widget cannot show, and stays mounted between opens: onMount and onCleanup in its content run once, not per open. Check what it holds.";

/** Turns `controlsContent` (and a `description` above it) into a `sheet`; false when the description cannot be read. */
function contentToSheet(el: JsxTag, content: JsxAttribute, body: Node, plan: Plan): boolean {
  const description = attrNamed(el, "description");
  const note = description ? attrValue(description) : undefined;
  if (description && !note) return false;
  const lead = note
    ? `<p>${Node.isStringLiteral(note) && !/[{}<>]/.test(note.getLiteralText()) ? note.getLiteralText() : `{${note.getText()}}`}</p>`
    : "";
  const text = note
    ? `sheet={() => <>${lead}${asChild(body)}</>}`
    : `sheet={() => ${body.getText()}}`;
  plan.edits.push({
    start: content.getStart(),
    end: content.getEnd(),
    text,
    status: "check",
    message: SHEET_NOTE,
  });
  if (description) plan.edits.push({ ...attrRange(description), text: "" });
  return true;
}

export const dialogContent: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-content", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-dialog-content");
      for (const el of dialogTags(file)) {
        const content = attrNamed(el, "controlsContent");
        const body = content ? attrValue(content) : undefined;
        if (content && body && !attrNamed(el, "sheet")) {
          if (!contentToSheet(el, content, body, plan)) continue;
        } else if (content) {
          plan.held.push({ start: content.getStart(), status: "fix", message });
        }
        for (const name of OTHER_CONTENT) {
          const attr = attrNamed(el, name);
          if (attr) plan.held.push({ start: attr.getStart(), status: "fix", message });
        }
      }
      return plan;
    });
  },
};

const JSON_LITERAL = new Set([
  SyntaxKind.StringLiteral,
  SyntaxKind.NumericLiteral,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.NoSubstitutionTemplateLiteral,
]);

function plainJson(node: Node | undefined): boolean {
  if (!node) return false;
  if (JSON_LITERAL.has(node.getKind())) return true;
  if (Node.isArrayLiteralExpression(node)) return node.getElements().every(plainJson);
  if (Node.isObjectLiteralExpression(node)) {
    return node
      .getProperties()
      .every((p) => Node.isPropertyAssignment(p) && plainJson(p.getInitializer()));
  }
  return false;
}

function builtByDebugMemo(file: SourceFile, node: Node | undefined): boolean {
  const callee = node && Node.isCallExpression(node) ? node.getExpression() : undefined;
  if (!callee || !Node.isIdentifier(callee)) return false;
  const decl = file
    .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
    .find((d) => d.getName() === callee.getText());
  return decl !== undefined && debugMemoOf(file, decl) !== undefined;
}

export const debugData: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-debug-data", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-debug-data");
      const widgets = localsOf(file, [SDK], "Widget");
      for (const el of [...dialogTags(file), ...tagsNamed(file, widgets)]) {
        const attr = attrNamed(el, "debugData");
        if (attr && !plainJson(attrValue(attr)) && !builtByDebugMemo(file, attrValue(attr))) {
          plan.held.push({ start: attr.getStart(), status: "fix", message });
        }
      }
      return plan;
    });
  },
};

export const schemaForm: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-schema-form", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-schema-form");
      for (const el of tagsNamed(file, localsOf(file, UI_AND_SDK, "SchemaForm"))) {
        plan.held.push({ start: el.getStart(), status: "fix", message });
      }
      return plan;
    });
  },
};
