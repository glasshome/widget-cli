import { type Identifier, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { localReferences } from "./ast";
import type { RuleImpl } from "./engine";
import {
  attrNamed,
  attrRange,
  attrsOf,
  hasSpread,
  childAsAttr,
  type JsxTag,
  meaningfulChildren,
  soleChild,
  stringValue,
  tagsNamed,
  tagText,
} from "./jsx-tools";
import { importedCalls, localsOf, SDK } from "./sdk-kit";
import { lineRange, removeProperty } from "./sdk-syntax";
import { type Edit, type Plan, renameTags, rewriteFile } from "./solid-edit";
import { CORE, ruleWhy } from "./solid-kit";

const emptyPlan = (): Plan => ({ edits: [], held: [] });
const widgetTags = (file: SourceFile) => tagsNamed(file, localsOf(file, [SDK], "Widget"));

export const variantRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-variant", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-variant");
      for (const el of widgetTags(file)) {
        const attr = attrNamed(el, "variant");
        if (!attr) continue;
        const plain = stringValue(attr) === "classic-glass";
        plan.edits.push({
          ...attrRange(attr),
          text: "",
          status: plain ? "done" : "check",
          ...(plain ? {} : { message }),
        });
      }
      return plan;
    });
  },
};

export const deadProps: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-dead-props", () => {
      const plan = emptyPlan();
      for (const el of widgetTags(file)) {
        for (const name of ["onDelete", "isEditMode"]) {
          const attr = attrNamed(el, name);
          if (attr) plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
        }
      }
      return plan;
    });
  },
};

const HANDLERS = new Set([
  "onPointerDown",
  "onPointerMove",
  "onPointerUp",
  "onPointerCancel",
  "onPointerEnter",
]);

type Use =
  | { kind: "ref"; attr: Node }
  | { kind: "bound" }
  | { kind: "drop"; node: Node; plain: boolean }
  | { kind: "touch"; property: Node; object: Node; attr: Node };

function attrOfExpression(node: Node): Node | undefined {
  const holder = node.getParent();
  const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  return attr && Node.isJsxAttribute(attr) ? attr : undefined;
}

function handlerName(attr: Node): string | undefined {
  if (!Node.isJsxAttribute(attr)) return undefined;
  const name = attr.getNameNode().getText();
  const lower = name.replace(/^on:/, "on").toLowerCase();
  return [...HANDLERS].find((h) => h.toLowerCase() === lower);
}

function classifyHandler(access: Node, prop: string): Use | undefined {
  const holder = access.getParent();
  const attr = attrOfExpression(access);
  if (attr && handlerName(attr) === prop) return { kind: "drop", node: attr, plain: true };
  if (!Node.isCallExpression(holder) || holder.getExpression() !== access) return undefined;
  const statement = holder.getParent();
  const fn = holder.getFirstAncestor(
    (a) => Node.isArrowFunction(a) || Node.isFunctionExpression(a),
  );
  const owner = fn ? attrOfExpression(fn) : undefined;
  if (!owner || !Node.isJsxAttribute(owner)) return undefined;
  if (Node.isArrowFunction(fn) && fn.getBody() === holder) {
    return { kind: "drop", node: owner, plain: false };
  }
  return Node.isExpressionStatement(statement)
    ? { kind: "drop", node: statement, plain: false }
    : undefined;
}

function classifyTouch(access: Node): Use | undefined {
  const holder = access.getParent();
  if (!Node.isCallExpression(holder)) return undefined;
  const property = holder.getParent();
  const object = property?.getParent();
  const attr = object ? attrOfExpression(object) : undefined;
  if (
    Node.isPropertyAssignment(property) &&
    object &&
    Node.isObjectLiteralExpression(object) &&
    attr &&
    Node.isJsxAttribute(attr) &&
    attr.getNameNode().getText() === "style"
  ) {
    return { kind: "touch", property, object, attr };
  }
  return undefined;
}

function classifyDispose(access: Node, local: string): Use | undefined {
  const holder = access.getParent();
  const call = Node.isCallExpression(holder) && holder.getExpression() === access ? holder : access;
  const parent = call.getParent();
  if (Node.isExpressionStatement(parent)) return { kind: "drop", node: parent, plain: false };
  if (Node.isCallExpression(parent) && parent.getExpression().getText() !== local) {
    const statement = parent.getParent();
    if (!Node.isExpressionStatement(statement)) return undefined;
    return { kind: "drop", node: statement, plain: call === access };
  }
  const arrow = call.getFirstAncestor((a) => Node.isArrowFunction(a));
  const outer = arrow?.getParent();
  const statement = outer?.getParent();
  if (
    arrow &&
    Node.isCallExpression(outer) &&
    Node.isExpressionStatement(statement) &&
    arrow.getBody() === call
  ) {
    return { kind: "drop", node: statement, plain: false };
  }
  return undefined;
}

function classify(access: Node, local: string): Use | undefined {
  if (Node.isJsxExpression(access)) {
    const owner = access.getParent();
    return Node.isJsxAttribute(owner) && owner.getNameNode().getText() === "ref"
      ? { kind: "bound" }
      : undefined;
  }
  if (!Node.isPropertyAccessExpression(access)) return undefined;
  const prop = access.getName();
  if (prop === "bindElement") {
    const attr = attrOfExpression(access);
    return attr && Node.isJsxAttribute(attr) && attr.getNameNode().getText() === "ref"
      ? { kind: "ref", attr }
      : undefined;
  }
  if (HANDLERS.has(prop)) return classifyHandler(access, prop);
  if (prop === "touchAction") return classifyTouch(access);
  return prop === "dispose" ? classifyDispose(access, local) : undefined;
}

const owningTag = (node: Node) =>
  node.getFirstAncestor((a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a));

function dropEdit(use: Extract<Use, { kind: "drop" | "touch" }>): Edit | undefined {
  if (use.kind === "drop") {
    const { start, end } = Node.isJsxAttribute(use.node)
      ? attrRange(use.node)
      : lineRange(use.node);
    return { start, end, text: "" };
  }
  const only = use.object.getChildrenOfKind(SyntaxKind.SyntaxList)[0]?.getChildren();
  const props = only?.filter((c) => c.getKind() !== SyntaxKind.CommaToken) ?? [];
  if (props.length === 1) return { ...attrRange(use.attr), text: "" };
  return Node.isObjectLiteralExpression(use.object)
    ? { ...removeProperty(use.object, use.property), text: "" }
    : undefined;
}

/** The edits that turn the hook's reads into one `ref={gestures}`; the refs are listed unless every read sat on one element. */
function gestureUseEdits(found: readonly Use[], local: string, message: string): Edit[] {
  const bound = found.filter((u): u is Extract<Use, { kind: "ref" }> => u.kind === "ref");
  const refEls = bound.map((u) => owningTag(u.attr));
  const together = found.every((u) => {
    const node = u.kind === "drop" ? u.node : u.kind === "touch" ? u.attr : undefined;
    const el = node ? owningTag(node) : undefined;
    return el === undefined || refEls.includes(el);
  });
  const plain = together && found.every((u) => u.kind !== "drop" || u.plain);
  const edits: Edit[] = bound.map((use) => ({
    start: use.attr.getStart(),
    end: use.attr.getEnd(),
    text: `ref={${local}}`,
    status: plain ? ("done" as const) : ("check" as const),
    ...(plain ? {} : { message }),
  }));
  for (const use of found) {
    if (use.kind !== "drop" && use.kind !== "touch") continue;
    const edit = dropEdit(use);
    if (edit) edits.push(edit);
  }
  return edits;
}

export const gesturesRef: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-gestures-ref", (_file, imports) => {
      const plan = emptyPlan();
      const message = ruleWhy("C-gestures-ref");
      for (const call of importedCalls(file, [SDK], "useWidgetGestures")) {
        const decl = call.getParent();
        const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
        if (!name || !Node.isIdentifier(name)) continue;
        const refs = localReferences(name).filter(
          (r): r is Identifier => Node.isIdentifier(r) && r !== name,
        );
        if (!refs.length) continue;
        const uses = refs.map((ref) => classify(ref.getParent() ?? ref, name.getText()));
        const found = uses.filter((u): u is Use => u !== undefined);
        if (
          found.length !== uses.length ||
          !found.some((u) => u.kind === "ref" || u.kind === "bound")
        ) {
          plan.held.push({
            start: call.getStart(),
            status: "fix",
            message: `This hook value is read beyond the pointer handlers, bindElement and touchAction. ${message}`,
          });
          continue;
        }
        plan.edits.push(...gestureUseEdits(found, name.getText(), message));
        imports.prune([CORE], "onCleanup");
      }
      return plan;
    });
  },
};

const FLAT: Record<string, string> = {
  WidgetAction: "Action",
  WidgetBackdrop: "Backdrop",
  WidgetChip: "Chip",
  WidgetChoice: "Choice",
  WidgetControls: "Controls",
  WidgetHead: "Head",
  WidgetHero: "Hero",
  WidgetLayer: "Layer",
  WidgetSliderFill: "SliderFill",
};

export const widgetParts: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-x", (_file, imports) => {
      const plan = emptyPlan();
      for (const [flat, part] of Object.entries(FLAT)) {
        for (const el of tagsNamed(file, localsOf(file, [SDK], flat))) {
          const widget = imports.local("Widget", [SDK], SDK);
          if (widget === undefined) continue;
          plan.edits.push(...renameTags(el, `${widget}.${part}`, "done"));
        }
        if (plan.edits.length) imports.prune([SDK], flat);
      }
      return plan;
    });
  },
};

type Kind = "Icon" | "Title" | "Status" | "Value";
const FLAT_KINDS: Record<string, Kind> = {
  WidgetIcon: "Icon",
  WidgetTitle: "Title",
  WidgetStatus: "Status",
  WidgetValue: "Value",
};

function kindOf(file: SourceFile, node: Node): Kind | undefined {
  if (!Node.isJsxElement(node) && !Node.isJsxSelfClosingElement(node)) return undefined;
  const tag = tagText(node);
  for (const widget of localsOf(file, [SDK], "Widget")) {
    for (const kind of ["Icon", "Title", "Status", "Value"] as const) {
      if (tag === `${widget}.${kind}`) return kind;
    }
  }
  for (const [flat, kind] of Object.entries(FLAT_KINDS)) {
    if (localsOf(file, [SDK], flat).includes(tag)) return kind;
  }
  return undefined;
}

function headParts(runs: { kind: Kind; el: JsxTag }[]): string | undefined {
  const kinds = runs.map((r) => r.kind).join();
  if (kinds !== "Icon,Title" && kinds !== "Icon,Title,Status") return undefined;
  const [icon, title, status] = runs.map((r) => r.el);
  if (!icon || !title || runs.some((r) => hasSpread(r.el))) return undefined;
  const iconAttrs = attrsOf(icon);
  const [iconAttr] = iconAttrs;
  if (iconAttrs.length !== 1 || iconAttr?.getNameNode().getText() !== "icon") return undefined;
  if (meaningfulChildren(icon).length || attrsOf(title).length) return undefined;
  const name = soleChild(title);
  if (!name) return undefined;
  const parts = [`icon=${iconAttr.getInitializer()?.getText() ?? ""}`, `name=${childAsAttr(name)}`];
  if (status) {
    const line = soleChild(status);
    if (!line || attrsOf(status).length) return undefined;
    parts.push(`eyebrow=${childAsAttr(line)}`);
  }
  return parts.join(" ");
}

export const statusValue: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-status-value", (_file, imports) => {
      const plan = emptyPlan();
      const parents = [
        ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
        ...file.getDescendantsOfKind(SyntaxKind.JsxFragment),
      ];
      const scanned = new Set<Node>();
      for (const parent of parents) {
        const kids = parent
          .getJsxChildren()
          .filter((c) => !(Node.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces()));
        let run: { kind: Kind; el: JsxTag }[] = [];
        const flush = () => {
          if (!run.length) return;
          const text = headParts(run);
          const first = run[0]?.el;
          const last = run.at(-1)?.el;
          const widget = text === undefined ? undefined : imports.local("Widget", [SDK], SDK);
          if (first && last && text !== undefined && widget !== undefined) {
            plan.edits.push({
              start: first.getStart(),
              end: last.getEnd(),
              text: `<${widget}.Head ${text} />`,
              status: "check",
              message: "Widget.Head draws the icon, name and eyebrow in one row; check the layout.",
            });
            for (const flat of Object.keys(FLAT_KINDS)) imports.prune([SDK], flat);
          } else {
            for (const { el } of run) {
              plan.held.push({
                start: el.getStart(),
                status: "fix",
                message:
                  "Widget.Head takes icon, name and eyebrow from one Icon, one Title and at most one Status in that order.",
              });
            }
          }
          run = [];
        };
        for (const kid of kids) {
          const kind = kindOf(file, kid);
          if (kind === "Value" && !scanned.has(kid)) {
            scanned.add(kid);
            flush();
            plan.held.push({ start: kid.getStart(), status: "fix", message: "Use Widget.Hero." });
          } else if (kind && kind !== "Value" && !scanned.has(kid)) {
            scanned.add(kid);
            run.push({ kind, el: kid as JsxTag });
          } else flush();
        }
        flush();
      }
      return plan;
    });
  },
};

const DOORS: Record<string, string> = {
  SectionIcon: "Sheet.Section draws its own heading; use its label.",
  SectionTitle: "Use Sheet.Section label.",
  ResponsiveDialogClose: "The sheet closes itself.",
};

function doorImports(file: SourceFile, name: string, message: string, plan: Plan): void {
  for (const decl of file.getImportDeclarations()) {
    for (const spec of decl.getNamedImports()) {
      if (spec.getName() === name && decl.getModuleSpecifierValue() === SDK) {
        plan.held.push({ start: spec.getStart(), status: "fix", message });
      }
    }
  }
}

export const uiDoors: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-ui-doors", () => {
      const plan = emptyPlan();
      for (const [name, message] of Object.entries(DOORS)) {
        const tags = tagsNamed(file, localsOf(file, [SDK], name));
        for (const el of tags) plan.held.push({ start: el.getStart(), status: "fix", message });
        if (!tags.length) doorImports(file, name, message, plan);
      }
      return plan;
    });
  },
};
