import { relative, sep } from "node:path";
import {
  type FunctionDeclaration,
  type JsxAttribute,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleContext } from "./engine";
import { attrNamed, attrRange, type JsxTag, tagsNamed, tagText } from "./jsx-tools";
import { localsOf, SDK } from "./sdk-kit";
import { defineWidgetObjects, propertyNamed } from "./sdk-syntax";
import type { Edit } from "./solid-edit";
import type { ScopeFunction } from "./sdk-kit";

const widgetLocals = (file: SourceFile): string[] => localsOf(file, [SDK], "Widget");

export const widgetTags = (file: SourceFile): JsxTag[] => tagsNamed(file, widgetLocals(file));

export const partTags = (file: SourceFile, part: string): JsxTag[] =>
  tagsNamed(
    file,
    widgetLocals(file).map((local) => `${local}.${part}`),
  );

export const unwrapParens = (node: Node | undefined): Node | undefined => {
  let cur = node;
  while (cur && Node.isParenthesizedExpression(cur)) cur = cur.getExpression();
  return cur;
};

export const attrExpression = (attr: JsxAttribute | undefined): Node | undefined => {
  const init = attr?.getInitializer();
  return init && Node.isJsxExpression(init) ? init.getExpression() : init;
};

export function insertAt(el: JsxTag): number {
  const opening = Node.isJsxElement(el) ? el.getOpeningElement() : el;
  const attrs = opening.getAttributes();
  return attrs.length ? (attrs.at(-1)?.getEnd() ?? 0) : opening.getTagNameNode().getEnd();
}

export function sheetAbsentShape(
  node: Node | undefined,
): { cond: Node; value: string; present: "yes" | "no" } | undefined {
  const expr = unwrapParens(node);
  if (!expr || !Node.isConditionalExpression(expr)) return undefined;
  const object = (branch: Node): ObjectLiteralExpression | undefined => {
    const inner = unwrapParens(branch);
    return inner && Node.isObjectLiteralExpression(inner) ? inner : undefined;
  };
  const yes = object(expr.getWhenTrue());
  const no = object(expr.getWhenFalse());
  const [full, empty, present] = yes?.getProperties().length
    ? [yes, no, "yes" as const]
    : [no, yes, "no" as const];
  if (!full || !empty || empty.getProperties().length) return undefined;
  const [only] = full.getProperties();
  if (full.getProperties().length !== 1 || !only) return undefined;
  if (Node.isPropertyAssignment(only) && only.getName() === "sheet") {
    const value = only.getInitializer();
    return value ? { cond: expr.getCondition(), value: value.getText(), present } : undefined;
  }
  if (Node.isShorthandPropertyAssignment(only) && only.getName() === "sheet") {
    return { cond: expr.getCondition(), value: "sheet", present };
  }
  return undefined;
}

export type ComponentFn = ScopeFunction;

export function widgetComponents(file: SourceFile): ComponentFn[] {
  const found: ComponentFn[] = [];
  for (const object of defineWidgetObjects(file)) {
    const prop = propertyNamed(object, "component");
    if (!prop) continue;
    const named = Node.isShorthandPropertyAssignment(prop)
      ? prop.getName()
      : Node.isPropertyAssignment(prop)
        ? prop.getInitializer()
        : undefined;
    const target = typeof named === "string" ? named : named;
    const fn = functionOf(file, target);
    if (fn && !found.includes(fn)) found.push(fn);
  }
  return found;
}

export function functionOf(
  file: SourceFile,
  target: Node | string | undefined,
): ComponentFn | undefined {
  if (target === undefined) return undefined;
  if (typeof target !== "string") {
    if (Node.isArrowFunction(target) || Node.isFunctionExpression(target)) return target;
    if (!Node.isIdentifier(target)) return undefined;
  }
  const name = typeof target === "string" ? target : target.getText();
  const declared: FunctionDeclaration | undefined = file.getFunction(name);
  if (declared) return declared;
  const init = file.getVariableDeclaration(name)?.getInitializer();
  return init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) ? init : undefined;
}

export function returnedExpression(fn: ComponentFn): { expr: Node | undefined; count: number } {
  const body = fn.getBody();
  if (!body) return { expr: undefined, count: 0 };
  if (!Node.isBlock(body)) return { expr: unwrapParens(body), count: 1 };
  const own = body
    .getDescendantsOfKind(SyntaxKind.ReturnStatement)
    .filter(
      (ret) =>
        ret.getFirstAncestor(
          (a) =>
            Node.isArrowFunction(a) ||
            Node.isFunctionExpression(a) ||
            Node.isFunctionDeclaration(a) ||
            Node.isMethodDeclaration(a),
        ) === fn,
    );
  return { expr: unwrapParens(own[0]?.getExpression()), count: own.length };
}

export function rendersWidget(file: SourceFile, fn: Node, seen = new Set<Node>()): boolean {
  if (seen.has(fn)) return false;
  seen.add(fn);
  const locals = widgetLocals(file);
  const tags = [
    ...fn.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...fn.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ];
  for (const tag of tags) {
    const name = tagText(tag);
    const head = name.split(".")[0] ?? name;
    if (locals.includes(head)) return true;
    const sibling = /^[A-Z]/.test(head) ? functionOf(file, head) : undefined;
    if (sibling && rendersWidget(file, sibling, seen)) return true;
  }
  return false;
}

export function importedFromRelative(file: SourceFile, name: string): boolean {
  const head = name.split(".")[0] ?? name;
  return (file.getLocal(head)?.getDeclarations() ?? []).some(
    (d) =>
      Node.isImportSpecifier(d) &&
      d.getImportDeclaration().getModuleSpecifierValue().startsWith("."),
  );
}

export function headNameText(widget: JsxTag, file: SourceFile): string | undefined {
  const heads = partTags(file, "Head").filter(
    (head) => head.getStart() >= widget.getStart() && head.getEnd() <= widget.getEnd(),
  );
  const [head] = heads;
  const attr = head ? attrNamed(head, "name") : undefined;
  const value = attrExpression(attr);
  return heads.length === 1 && value ? value.getText() : undefined;
}

export function columnOf(node: Node): { indent: string; alone: boolean } {
  const text = node.getSourceFile().getFullText();
  const start = node.getStart();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const before = text.slice(lineStart, start);
  return { indent: /^[ \t]*/.exec(before)?.[0] ?? "", alone: /^[ \t]*$/.test(before) };
}

export function shifted(text: string, by: number): string | undefined {
  const lines = text.split("\n");
  const out: string[] = [lines[0] ?? ""];
  for (const line of lines.slice(1)) {
    if (!line.trim()) out.push(line);
    else if (by >= 0) out.push(" ".repeat(by) + line);
    else if (line.startsWith(" ".repeat(-by))) out.push(line.slice(-by));
    else return undefined;
  }
  return out.join("\n");
}

export function layered(site: Node, root: Node, local: string, attrs: readonly string[]): string {
  const open = `<${local}${attrs.map((attr) => ` ${attr}`).join("")}>`;
  const text = root.getText();
  const { indent } = columnOf(site);
  const inner = columnOf(root);
  const flat = `${open}<${local}.Layer>${text}</${local}.Layer></${local}>`;
  if (!text.includes("\n") && attrs.length === 0) return flat;
  if (text.includes("`")) return flat;
  const target = `${indent}    `;
  const body = text.includes("\n")
    ? inner.alone
      ? shifted(text, target.length - inner.indent.length)
      : undefined
    : text;
  if (body === undefined) return flat;
  return `${open}\n${indent}  <${local}.Layer>\n${target}${body}\n${indent}  </${local}.Layer>\n${indent}</${local}>`;
}

export function widgetNameOf(ctx: RuleContext, file: SourceFile): string | undefined {
  const rel = relative(ctx.root, file.getFilePath()).split(sep);
  const widget = rel[0] === "src" ? rel[1] : undefined;
  return widget && ctx.widgets.includes(widget) ? ctx.manifestName(widget) : undefined;
}

export function dropAttrs(
  el: JsxTag,
  drops: readonly JsxAttribute[],
  mark: { status?: Edit["status"]; message?: string } = {},
): Edit[] {
  if (!drops.length) return [];
  const opening = Node.isJsxElement(el) ? el.getOpeningElement() : el;
  const all = opening.getAttributes().length === drops.length;
  if (all) {
    const start = opening.getTagNameNode().getEnd();
    return [{ start, end: opening.getEnd(), text: Node.isJsxElement(el) ? ">" : " />", ...mark }];
  }
  return drops.map((attr, index) => ({
    ...attrRange(attr),
    text: "",
    ...(index === 0 ? mark : {}),
  }));
}

export function reindent(body: string, indent: string): string {
  const lines = body
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "")
    .split("\n");
  const width = Math.min(
    ...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)?.[0].length ?? 0),
  );
  return lines
    .map((l) => (l.trim() ? indent + l.slice(width) : l))
    .join("\n")
    .trimStart();
}
