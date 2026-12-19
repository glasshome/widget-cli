import {
  type CallExpression,
  type Identifier,
  type ObjectBindingPattern,
  type ObjectLiteralExpression,
  type JsxAttribute,
  type JsxElement,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { localReferences } from "./ast";
import { type DebugMemo, debugMemoOf } from "./debug-memo";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import { firstEntity } from "./head-kit";
import { attrNamed, attrRange, openingOf, tagText } from "./jsx-tools";
import { importedCalls, localsOf, SDK } from "./sdk-kit";
import { lineRange, manifestObjects, removeProperty } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";
import { attrExpression, reindent, unwrapParens, widgetTags } from "./widget-kit";

const ENTITIES =
  "useWidgetEntityGroup is gone. Read the entities with useEntities(() => props.config.entities).";
const AGGREGATE =
  "The SDK no longer aggregates a group. Compute the aggregate from useEntities in the widget.";
const NO_ICON =
  "The SDK draws the empty state's icon from the manifest; the icon you passed is gone.";
const EMPTY_PROP =
  "Widget takes empty, not emptyState. The SDK draws the empty state when every entity setting is empty; pass empty={{ title, message }} for your own words.";
const SHOW_MSG =
  "The Widget hides its parts while its entity settings are empty, which is not the same test as hasEntities. Check the parts show when you expect.";
const COUNT_MSG =
  "count() is now the number of ids in the setting, which can differ from the entities that resolve. Check the number shown.";
const WORDS = new Set(["title", "message"]);

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

type Member = "emptyState" | "hasEntities" | "count" | "other";

interface Read {
  member: string;
  call: Node;
  anchor: Node;
}

const memberKind = (name: string): Member =>
  name === "emptyState" || name === "hasEntities" || name === "count" ? name : "other";

const callOf = (ref: Node): Node => {
  const call = ref.getParent();
  return Node.isCallExpression(call) && call.getExpression() === ref ? call : ref;
};

function identifierReads(name: Identifier): Read[] | undefined {
  const found: Read[] = [];
  for (const ref of localReferences(name)) {
    if (ref === name) continue;
    const access = ref.getParent();
    if (!Node.isPropertyAccessExpression(access) || access.getExpression() !== ref)
      return undefined;
    const call = access.getParent();
    const own = Node.isCallExpression(call) && call.getExpression() === access ? call : access;
    found.push({ member: access.getName(), call: own, anchor: access });
  }
  return found;
}

function patternReads(name: ObjectBindingPattern): Read[] | undefined {
  const found: Read[] = [];
  for (const element of name.getElements()) {
    const local = element.getNameNode();
    if (!Node.isIdentifier(local)) return undefined;
    const member = element.getPropertyNameNode()?.getText() ?? local.getText();
    const refs = localReferences(local).filter((r) => r !== local);
    if (!refs.length) found.push({ member, call: element, anchor: element });
    for (const ref of refs) found.push({ member, call: callOf(ref), anchor: element });
  }
  return found;
}

function readsOf(name: Node): Read[] | undefined {
  if (Node.isIdentifier(name)) return identifierReads(name);
  if (Node.isObjectBindingPattern(name)) return patternReads(name);
  return undefined;
}

interface Config {
  count: string | undefined;
  exactCount: boolean;
  words: string[];
  icon: boolean;
  ok: boolean;
}

/** Reads the emptyStateConfig words into `out`; false for a key the upgrade does not know. */
function emptyStateWords(init: ObjectLiteralExpression, out: Config): boolean {
  for (const inner of init.getProperties()) {
    if (!Node.isPropertyAssignment(inner)) return false;
    const name = inner.getName();
    if (WORDS.has(name)) out.words.push(`${name}: ${inner.getInitializer()?.getText() ?? ""}`);
    else if (name === "icon") out.icon = true;
    else return false;
  }
  return true;
}

function configProp(prop: Node, out: Config): boolean {
  if (Node.isShorthandPropertyAssignment(prop) && prop.getName() === "entities") {
    out.count = "entities().length";
    out.exactCount = true;
    return true;
  }
  if (!Node.isPropertyAssignment(prop)) return false;
  const init = prop.getInitializer();
  const key = prop.getName();
  if (key === "aggregationMode") return true;
  if (key === "entityIds" && init && Node.isArrowFunction(init)) {
    const body = init.getBody();
    if (Node.isPropertyAccessExpression(body)) out.count = `${body.getText()}.length`;
    return true;
  }
  if (key === "entities" && init && Node.isIdentifier(init)) {
    out.count = `${init.getText()}().length`;
    out.exactCount = true;
    return true;
  }
  if (key === "emptyStateConfig" && init && Node.isObjectLiteralExpression(init)) {
    return emptyStateWords(init, out);
  }
  return false;
}

function configOf(call: CallExpression): Config {
  const arg = unwrapParens(call.getArguments()[0]);
  const bad: Config = { count: undefined, exactCount: false, words: [], icon: false, ok: false };
  if (!arg || !Node.isObjectLiteralExpression(arg)) return bad;
  const out: Config = { count: undefined, exactCount: false, words: [], icon: false, ok: true };
  for (const prop of arg.getProperties()) {
    if (!configProp(prop, out)) return bad;
  }
  return out;
}

function showAround(file: SourceFile, call: Node): JsxElement | undefined {
  const holder = call.getParent();
  const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  if (!attr || !Node.isJsxAttribute(attr) || attr.getNameNode().getText() !== "when")
    return undefined;
  const tag = attr.getFirstAncestor(
    (a) => Node.isJsxOpeningElement(a) || Node.isJsxSelfClosingElement(a),
  );
  const el = tag?.getParent();
  const shows = localsOf(file, ["solid-js"], "Show");
  const show = Node.isJsxElement(el) ? el : undefined;
  if (!show || !shows.includes(tagText(show)) || openingOf(show).getAttributes().length !== 1) {
    return undefined;
  }
  return Node.isJsxElement(show.getParent()) ? show : undefined;
}

const emptyAttrOf = (file: SourceFile, node: Node): JsxAttribute | undefined => {
  const holder = node.getParent();
  const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  if (!attr || !Node.isJsxAttribute(attr) || attr.getNameNode().getText() !== "emptyState")
    return undefined;
  const tag = attr.getParent()?.getParent();
  return tag && widgetTags(file).some((w) => openingOf(w) === tag || w === tag) ? attr : undefined;
};

interface GroupRun {
  file: SourceFile;
  config: Config;
  reads: readonly Read[];
  handled: Set<JsxAttribute>;
}

function emptyPropEdit(run: GroupRun, read: Read): Edit | undefined {
  const attr = Node.isCallExpression(read.call) ? emptyAttrOf(run.file, read.call) : undefined;
  const widget = attr?.getParent()?.getParent();
  const tag = widgetTags(run.file).find((w) => openingOf(w) === widget || w === widget);
  if (!attr || !tag || attrNamed(tag, "empty")) return undefined;
  const { config } = run;
  const text = config.words.length ? `empty={{ ${config.words.join(", ")} }}` : "";
  const status = config.icon ? ("check" as const) : ("done" as const);
  const note = config.icon ? { message: NO_ICON } : {};
  run.handled.add(attr);
  if (text) return { start: attr.getStart(), end: attr.getEnd(), text, status, ...note };
  return { ...attrRange(attr), text: "", status, ...note };
}

function showEdit(run: GroupRun, read: Read): Edit | undefined {
  const show = Node.isCallExpression(read.call) ? showAround(run.file, read.call) : undefined;
  if (!show) return undefined;
  const { config } = run;
  const text = run.file.getFullText();
  const from = show.getOpeningElement().getEnd();
  const to = show.getClosingElement().getStart();
  const counts = run.reads
    .filter(
      (r) =>
        r.member === "count" &&
        config.count !== undefined &&
        r.call.getStart() >= from &&
        r.call.getEnd() <= to,
    )
    .sort((a, b) => b.call.getStart() - a.call.getStart());
  let inner = text.slice(from, to);
  for (const c of counts) {
    inner =
      inner.slice(0, c.call.getStart() - from) +
      (config.count ?? "") +
      inner.slice(c.call.getEnd() - from);
  }
  const indent =
    /^[ \t]*/.exec(
      text.slice(text.lastIndexOf("\n", show.getStart() - 1) + 1, show.getStart()),
    )?.[0] ?? "";
  return {
    start: show.getStart(),
    end: show.getEnd(),
    text: reindent(inner, indent),
    status: "check",
    message: SHOW_MSG,
  };
}

function countEdit(run: GroupRun, read: Read): Edit | undefined {
  const { config } = run;
  if (config.count === undefined || !Node.isCallExpression(read.call)) return undefined;
  return {
    start: read.call.getStart(),
    end: read.call.getEnd(),
    text: config.count,
    ...(config.exactCount
      ? { status: "done" as const }
      : { status: "check" as const, message: COUNT_MSG }),
  };
}

const READ_EDITS: Record<string, (run: GroupRun, read: Read) => Edit | undefined> = {
  emptyState: emptyPropEdit,
  hasEntities: showEdit,
  count: countEdit,
};

/** The edits that retire one `useWidgetEntityGroup` call, or undefined when a read has no rewrite. */
function groupEdits(run: GroupRun): Edit[] | undefined {
  const { config, reads } = run;
  if (!config.ok) return undefined;
  if (config.words.length && !reads.some((r) => r.member === "emptyState")) return undefined;
  const edits: Edit[] = [];
  for (const read of reads) {
    const make = READ_EDITS[read.member];
    if (!make) continue;
    const edit = make(run, read);
    if (!edit) return undefined;
    edits.push(edit);
  }
  return edits;
}

function otherMembersHeld(reads: readonly Read[], plan: Plan): boolean {
  const others = reads.filter((r) => memberKind(r.member) === "other");
  for (const read of others) {
    const aggregate = /aggregat|groupData/i.test(read.member);
    plan.held.push({
      start: read.anchor.getStart(),
      status: "fix",
      message: aggregate ? AGGREGATE : ENTITIES,
    });
  }
  return others.length > 0;
}

function groupCall(
  file: SourceFile,
  call: CallExpression,
  handled: Set<JsxAttribute>,
  plan: Plan,
  imports: PlanImports,
): void {
  const decl = call.getParent();
  const statement = Node.isVariableDeclaration(decl) ? decl.getVariableStatement() : undefined;
  const reads = Node.isVariableDeclaration(decl) ? readsOf(decl.getNameNode()) : undefined;
  if (!statement || !reads || statement.getDeclarations().length !== 1) {
    plan.held.push({ start: call.getStart(), status: "fix", message: ENTITIES });
    return;
  }
  if (otherMembersHeld(reads, plan)) return;
  const edits = groupEdits({ file, config: configOf(call), reads, handled });
  if (!edits || !reads.length) {
    plan.held.push({ start: call.getStart(), status: "fix", message: ENTITIES });
    return;
  }
  plan.edits.push(...edits, { ...lineRange(statement), text: "" });
  imports.prune([SDK], "useWidgetEntityGroup");
  imports.prune(["solid-js"], "Show");
}

export const emptyState: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-empty-state", (_f, imports) => {
      const plan = emptyPlan();
      const handled = new Set<JsxAttribute>();
      for (const call of importedCalls(file, [SDK], "useWidgetEntityGroup")) {
        groupCall(file, call, handled, plan, imports);
      }
      for (const el of widgetTags(file)) {
        const attr = attrNamed(el, "emptyState");
        if (attr && !handled.has(attr)) {
          plan.held.push({ start: attr.getStart(), status: "fix", message: EMPTY_PROP });
        }
      }
      return plan;
    });
  },
};

const GUARD_GONE =
  "The guard that kept the debug view empty without an entity is gone; the view now opens with none.";
const NO_DEBUG =
  "The SDK shows config and entities in the debug view. Pass only extras through debug.";

/** The Widget attribute that reads the debug memo, when the memo is read once, there. */
function debugAttr(file: SourceFile, name: Identifier): JsxAttribute | undefined {
  const refs = localReferences(name).filter(
    (r): r is Identifier => r !== name && Node.isIdentifier(r),
  );
  const call = refs[0]?.getParent();
  const holder = Node.isCallExpression(call) ? call.getParent() : undefined;
  const attr = Node.isJsxExpression(holder) ? holder.getParent() : undefined;
  const tag = attr?.getParent()?.getParent();
  const widget = widgetTags(file).find((w) => openingOf(w) === tag || w === tag);
  if (refs.length !== 1 || !attr || !Node.isJsxAttribute(attr) || !widget) return undefined;
  return ["debug", "debugData"].includes(attr.getNameNode().getText()) ? attr : undefined;
}

function debugEdit(attr: JsxAttribute, memo: DebugMemo): Edit {
  const extras = memo.build.getArguments()[2];
  const status = memo.guarded ? ("check" as const) : ("done" as const);
  const note = memo.guarded ? { message: GUARD_GONE } : {};
  return extras
    ? {
        start: attr.getStart(),
        end: attr.getEnd(),
        text: `debug={${extras.getText()}}`,
        status,
        ...note,
      }
    : { ...attrRange(attr), text: "", status, ...note };
}

export const debugExtras: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-debug-extras", (_f, imports) => {
      const plan = emptyPlan();
      const builders = importedCalls(file, [SDK], "buildDebugData");
      const handled = new Set<Node>();
      for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
        const statement = decl.getVariableStatement();
        const name = decl.getNameNode();
        if (!Node.isIdentifier(name) || !statement || statement.getDeclarations().length !== 1)
          continue;
        const memo = debugMemoOf(file, decl);
        const attr = memo ? debugAttr(file, name) : undefined;
        if (!memo || !attr) continue;
        handled.add(memo.build);
        plan.edits.push(debugEdit(attr, memo));
        plan.edits.push({ ...lineRange(statement), text: "" });
        imports.prune([SDK], "buildDebugData");
        imports.prune([SDK], "WidgetDebugData");
        imports.prune(["solid-js"], "createMemo");
      }
      for (const build of builders) {
        if (!handled.has(build))
          plan.held.push({ start: build.getStart(), status: "fix", message: NO_DEBUG });
      }
      return plan;
    });
  },
};

export const groupRows: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-group-rows", () => {
      const plan = emptyPlan();
      const info = firstEntity(file);
      const sheets = localsOf(file, [SDK], "Sheet").map((local) => `${local}.Section`);
      if (!info) return plan;
      for (const el of [
        ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
        ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
      ]) {
        if (!sheets.includes(tagText(el))) continue;
        const rows = attrNamed(el, "rows");
        if (rows && attrExpression(rows)?.getText() === `props.config.${info.field}`) {
          plan.held.push({ start: el.getStart(), status: "fix", message: ruleWhy("C-group-rows") });
        }
      }
      return plan;
    });
  },
};

const EXAMPLE_TITLE =
  "The example's title went with the title field. It changes the catalog preview only if the title was shown there.";

function ownsTitle(file: SourceFile): boolean {
  const fields = localsOf(file, [SDK], "field");
  return file.getDescendantsOfKind(SyntaxKind.PropertyAssignment).some((prop) => {
    const init = prop.getInitializer();
    if (prop.getName() !== "title" || !init || !Node.isCallExpression(init)) return false;
    const callee = init.getExpression().getText();
    return fields.some((f) => callee.startsWith(`${f}.`) && callee !== `${f}.title`);
  });
}

function exampleTitle(example: Node): { object: ObjectLiteralExpression; title: Node } | undefined {
  if (!Node.isObjectLiteralExpression(example)) return undefined;
  const config = example.getProperty("config");
  const object = Node.isPropertyAssignment(config) ? config.getInitializer() : undefined;
  if (!object || !Node.isObjectLiteralExpression(object)) return undefined;
  const title = object.getProperty("title");
  return title ? { object, title } : undefined;
}

function exampleTitleEdits(file: SourceFile): Edit[] {
  const lists = manifestObjects(file).flatMap((manifest) => {
    const examples = manifest.getProperty("examples");
    const list = Node.isPropertyAssignment(examples) ? examples.getInitializer() : undefined;
    return list && Node.isArrayLiteralExpression(list) ? list.getElements() : [];
  });
  return lists.flatMap((example) => {
    const found = exampleTitle(example);
    if (!found) return [];
    const { start, end } = removeProperty(found.object, found.title);
    return [{ start, end, text: "", status: "check" as const, message: EXAMPLE_TITLE }];
  });
}

const callsField = (init: Node | undefined, fields: readonly string[], plain: boolean): boolean =>
  !!init &&
  Node.isCallExpression(init) &&
  fields.some((f) =>
    plain
      ? init.getExpression().getText() === `${f}.title`
      : init.getExpression().getText().startsWith(`${f}.`),
  );

function titleProperties(
  file: SourceFile,
  plan: Plan,
  fields: readonly string[],
): { ownTitle: boolean; removed: boolean } {
  let ownTitle = false;
  let removed = false;
  for (const prop of file.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    if (prop.getName() !== "title") continue;
    const init = prop.getInitializer();
    const object = prop.getParent();
    if (callsField(init, fields, true)) {
      if (Node.isObjectLiteralExpression(object)) {
        plan.edits.push({ ...removeProperty(object, prop), text: "", status: "done" });
        removed = true;
      }
    } else if (callsField(init, fields, false)) {
      ownTitle = true;
    }
  }
  return { ownTitle, removed };
}

export const titleField: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-title-field", () => {
      const plan = emptyPlan();
      const message = ruleWhy("C-title-field");
      const found = titleProperties(file, plan, localsOf(file, [SDK], "field"));
      const ownTitle =
        found.ownTitle ||
        file
          .getDirectory()
          .getSourceFiles()
          .some((other) => other !== file && ownsTitle(other));
      if (found.removed && !ownTitle) plan.edits.push(...exampleTitleEdits(file));
      if (!ownTitle) {
        for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
          if (/^\w+\.config\.title$/.test(access.getText())) {
            plan.held.push({ start: access.getStart(), status: "fix", message });
          }
        }
      }
      return plan;
    });
  },
};
