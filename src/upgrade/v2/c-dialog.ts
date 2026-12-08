import { type CallExpression, type Identifier, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { localReferences } from "./ast";
import type { RuleImpl } from "./engine";
import {
  allTags,
  attrNamed,
  attrRange,
  attrValue,
  childAsValue,
  isJsxValue,
  type JsxTag,
  meaningfulChildren,
  openingOf,
  propertyKey,
  soleChild,
  stringValue,
  tagsNamed,
  tagText,
} from "./jsx-tools";
import {
  Hoister,
  importedCalls,
  localsOf,
  scopeFunction,
  SDK,
  UI_MODULES,
  WIDGET,
} from "./sdk-kit";
import { lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Held, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";

const PRESS_ATTR = /^on(Click|Pointer[A-Za-z]*)$/;
const DIALOG_STATE = new Set([
  "showDialog",
  "setShowDialog",
  "openDialog",
  "closeDialog",
  "activeTab",
  "setActiveTab",
]);
const UI_AND_SDK: readonly string[] = [SDK, ...UI_MODULES];

const dialogTags = (file: SourceFile) => tagsNamed(file, localsOf(file, [SDK], "WidgetDialog"));

const emptyPlan = (): Plan => ({ edits: [], held: [] });

export const dialogBag: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-bag", (_file, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-dialog-bag");
      for (const el of dialogTags(file)) {
        for (const spread of openingOf(el).getAttributes().filter(Node.isJsxSpreadAttribute)) {
          const expr = spread.getExpression();
          if (!Node.isIdentifier(expr)) continue;
          const name = expr.getText();
          const range = attrRange(spread);
          const decl = file.getVariableDeclaration(name);
          if (decl) {
            const keys = bagKeys(file, decl.getInitializer());
            if (!keys) continue;
            plan.edits.push({ ...range, text: "", status: "done" });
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
            continue;
          }
          const spec = file
            .getImportDeclarations()
            .filter((d) => d.getModuleSpecifierValue().startsWith("."))
            .flatMap((d) => d.getNamedImports())
            .find((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name);
          if (!spec) continue;
          plan.edits.push({ ...range, text: "", status: "check", message });
          imports.prune([spec.getImportDeclaration().getModuleSpecifierValue()], spec.getName());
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

export const dialogContent: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-content", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-dialog-content");
      for (const el of dialogTags(file)) {
        const content = attrNamed(el, "controlsContent");
        const body = content ? attrValue(content) : undefined;
        if (content && body && !attrNamed(el, "sheet")) {
          const description = attrNamed(el, "description");
          const note = description ? attrValue(description) : undefined;
          if (description && !note) continue;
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
            status: note ? "done" : "check",
            ...(note
              ? {}
              : {
                  message:
                    "The sheet draws only what the widget cannot show, and stays mounted between opens: onMount and onCleanup in its content run once, not per open. Check what it holds.",
                }),
          });
          if (description) plan.edits.push({ ...attrRange(description), text: "" });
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

export const debugData: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-debug-data", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-debug-data");
      const widgets = localsOf(file, [SDK], "Widget");
      for (const el of [...dialogTags(file), ...tagsNamed(file, widgets)]) {
        const attr = attrNamed(el, "debugData");
        if (attr && !plainJson(attrValue(attr))) {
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

function isPressAttr(attr: Node | undefined): boolean {
  if (!attr || !Node.isJsxAttribute(attr)) return false;
  const name = attr.getNameNode().getText();
  if (PRESS_ATTR.test(name)) return true;
  if (name !== "run") return false;
  const tag = attr.getFirstAncestor(
    (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
  );
  const text =
    tag && (Node.isJsxOpeningElement(tag) || Node.isJsxSelfClosingElement(tag))
      ? tag.getTagNameNode().getText()
      : "";
  return text.endsWith(".Action");
}

function pressSlot(node: Node): boolean {
  const parent = node.getParent();
  if (Node.isJsxExpression(parent)) return isPressAttr(parent.getParent());
  const key = propertyKey(parent);
  return key === "tap" || key === "hold" || key === "action";
}

function functionOf(node: Node): Node | undefined {
  return node.getFirstAncestor(
    (a) =>
      Node.isArrowFunction(a) ||
      Node.isFunctionExpression(a) ||
      Node.isFunctionDeclaration(a) ||
      Node.isMethodDeclaration(a),
  );
}

function inPress(node: Node, seen: Set<Node> = new Set()): boolean {
  const fn = functionOf(node);
  if (!fn || seen.has(fn)) return false;
  seen.add(fn);
  if (pressSlot(fn)) return true;
  const parent = fn.getParent();
  const name = Node.isFunctionDeclaration(fn)
    ? fn.getNameNode()
    : Node.isVariableDeclaration(parent)
      ? parent.getNameNode()
      : undefined;
  if (!name || !Node.isIdentifier(name)) return false;
  const refs = localReferences(name).filter(
    (ref) => ref !== name && !ref.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
  );
  return refs.length > 0 && refs.every((ref) => pressSlot(ref) || inPress(ref, seen));
}

function afterAwait(call: Node): boolean {
  const fn = functionOf(call);
  if (!fn) return false;
  return fn
    .getDescendantsOfKind(SyntaxKind.AwaitExpression)
    .some((a) => a.getEnd() <= call.getStart() && functionOf(a) === fn);
}

function insideHold(node: Node): boolean {
  return node.getAncestors().some((a) => propertyKey(a) === "hold");
}

function plainSheet(file: SourceFile, call: Node): boolean {
  const scope = scopeFunction(call) ?? file;
  const shells = [...localsOf(file, [SDK], "Widget"), ...localsOf(file, [SDK], "WidgetDialog")];
  return allTags(file).some((el) => {
    if (!shells.includes(tagText(el)) || !scope.containsRange(el.getPos(), el.getEnd())) {
      return false;
    }
    const attr = attrNamed(el, "sheet");
    const value = attr ? attrValue(attr) : undefined;
    return value !== undefined && (Node.isArrowFunction(value) || Node.isFunctionExpression(value));
  });
}

const NO_SHEET =
  "This widget has no sheet, so openSheet opens nothing. The SDK empty state opens settings on a tap or a hold.";
const OUTSIDE_PRESS =
  "openSheet opens only while a press inside the widget is handled; this call runs outside one and opens nothing.";
const NO_SETTINGS =
  "useWidget has no call that opens settings. The SDK empty state opens them on a tap or a hold.";
const NO_STATE = "useWidget does not report whether the sheet is open. Keep your own signal.";
const IN_HOLD =
  "A hold gesture cannot open the sheet in SDK 2: openSheet opens only from a press. Move the open to a tap or an onClick.";
const NO_TABS = "The sheet has no tabs to switch.";
const NO_NAME =
  "useWidget has no such call: use widget.openSheet() or widget.closeSheet() from a press.";

interface DialogBinding {
  key: string;
  element: Node;
  name: Identifier;
}

function bindingsOf(file: SourceFile) {
  const found: { call: CallExpression; pattern: Node; items: DialogBinding[] }[] = [];
  for (const call of importedCalls(file, [SDK], "useWidgetDialog")) {
    const decl = call.getParent();
    if (!Node.isVariableDeclaration(decl)) continue;
    const pattern = decl.getNameNode();
    if (!Node.isObjectBindingPattern(pattern)) continue;
    const items = pattern.getElements().flatMap((element) => {
      const name = element.getNameNode();
      const key = element.getPropertyNameNode()?.getText() ?? name.getText();
      return Node.isIdentifier(name) ? [{ key, element, name }] : [];
    });
    found.push({ call, pattern, items });
  }
  return found;
}

function referencesOf(item: DialogBinding): Identifier[] {
  return localReferences(item.name).filter(
    (ref): ref is Identifier =>
      Node.isIdentifier(ref) &&
      ref !== item.name &&
      !ref.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
  );
}

export const dialogOpen: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dialog-open", (_file, imports) => {
      const plan = emptyPlan();
      const hoister = new Hoister(file, imports);
      const names = new Map<string, string>();
      for (const group of bindingsOf(file)) {
        for (const item of group.items) names.set(item.name.getText(), item.key);
      }
      const hold = (node: Node, message: string) =>
        plan.held.push({ start: node.getStart(), status: "fix", message } satisfies Held);
      const change = (node: Node, text: string, extra: Partial<Edit> = {}) =>
        plan.edits.push({
          start: node.getStart(),
          end: node.getEnd(),
          text: wrapped(node, text),
          status: "done",
          ...extra,
        });

      for (const group of bindingsOf(file)) {
        for (const item of group.items) {
          if (item.key === "dialogProps") {
            for (const ref of referencesOf(item)) {
              if (Node.isPropertyAccessExpression(ref.getParent())) hold(ref, NO_STATE);
            }
            continue;
          }
          if (!DIALOG_STATE.has(item.key)) continue;
          for (const ref of referencesOf(item)) {
            const call = ref.getParent();
            const isCall = Node.isCallExpression(call) && call.getExpression() === ref;
            if (!isCall) {
              const opens = item.key === "openDialog" || item.key === "setShowDialog";
              hold(ref, opens && insideHold(ref) ? IN_HOLD : NO_NAME);
              continue;
            }
            const args = call.getArguments();
            if (item.key === "showDialog" || item.key === "activeTab") {
              hold(call, NO_STATE);
              continue;
            }
            if (item.key === "setActiveTab") {
              hold(call, NO_TABS);
              continue;
            }
            let open: string | undefined;
            let close = false;
            if (item.key === "closeDialog") close = true;
            else if (item.key === "openDialog") {
              if (args.length) {
                hold(call, NO_SETTINGS);
                continue;
              }
              open = "open";
            } else {
              const [arg] = args;
              if (args.length !== 1 || !arg) continue;
              const text = arg.getText();
              if (text === "false") close = true;
              else if (text === "true") open = "open";
              else if (
                arg
                  .getDescendantsOfKind(SyntaxKind.Identifier)
                  .some((id) => names.has(id.getText()))
              ) {
                hold(call, NO_STATE);
                continue;
              } else open = text;
            }
            if (close) {
              const widget = hoister.bind(call, WIDGET);
              if (widget === undefined) hold(call, NO_NAME);
              else change(call, `${widget}.closeSheet()`);
              continue;
            }
            if (insideHold(call)) {
              hold(call, IN_HOLD);
              continue;
            }
            if (!inPress(call) || afterAwait(call)) {
              hold(call, OUTSIDE_PRESS);
              continue;
            }
            const widget = hoister.bind(call, WIDGET);
            if (widget === undefined || open === undefined) {
              hold(call, NO_NAME);
              continue;
            }
            const sheet = plainSheet(file, call);
            const text =
              open === "open"
                ? `${widget}.openSheet()`
                : `${open} ? ${widget}.openSheet() : ${widget}.closeSheet()`;
            change(call, text, sheet ? {} : { status: "check", message: NO_SHEET });
          }
        }
      }
      plan.edits.push(...hoister.edits());
      plan.edits.push(...unusedState(file, imports));
      return plan;
    });
  },
};

function unusedState(file: SourceFile, imports: { prune(m: readonly string[], n: string): void }) {
  const edits: Edit[] = [];
  for (const group of bindingsOf(file)) {
    const dead = group.items.filter(
      (item) => DIALOG_STATE.has(item.key) && referencesOf(item).length === 0,
    );
    if (!dead.length) continue;
    const kept = group.pattern
      .getChildrenOfKind(SyntaxKind.BindingElement)
      .filter((el) => !dead.some((d) => d.element === el));
    const statement = group.call.getFirstAncestorByKind(SyntaxKind.VariableStatement);
    if (!kept.length && statement?.getDeclarations().length === 1) {
      const { start, end } = lineRange(statement);
      edits.push({ start, end, text: "" });
      imports.prune([SDK], "useWidgetDialog");
    } else if (kept.length) {
      edits.push({
        start: group.pattern.getStart(),
        end: group.pattern.getEnd(),
        text: `{ ${kept.map((el) => el.getText()).join(", ")} }`,
      });
    }
  }
  return edits;
}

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
