import {
  type JsxAttribute,
  type JsxElement,
  type JsxSelfClosingElement,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

export type JsxTag = JsxElement | JsxSelfClosingElement;

export const openingOf = (el: JsxTag) => (Node.isJsxElement(el) ? el.getOpeningElement() : el);

export const tagText = (el: JsxTag): string => openingOf(el).getTagNameNode().getText();

export function allTags(file: SourceFile): JsxTag[] {
  return [
    ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].sort((a, b) => a.getStart() - b.getStart());
}

export function tagsNamed(file: SourceFile, tags: readonly string[]): JsxTag[] {
  if (!tags.length) return [];
  return allTags(file).filter((el) => tags.includes(tagText(el)));
}

export function attrsOf(el: JsxTag): JsxAttribute[] {
  return openingOf(el).getAttributes().filter(Node.isJsxAttribute);
}

export const hasSpread = (el: JsxTag): boolean =>
  openingOf(el).getAttributes().some(Node.isJsxSpreadAttribute);

export function attrNamed(el: JsxTag, name: string): JsxAttribute | undefined {
  return attrsOf(el).find((attr) => attr.getNameNode().getText() === name);
}

export function attrRange(attr: Node): { start: number; end: number } {
  const text = attr.getSourceFile().getFullText();
  let start = attr.getStart();
  while (start > 0 && /\s/.test(text[start - 1] ?? "")) start -= 1;
  return { start, end: attr.getEnd() };
}

export function attrValue(attr: JsxAttribute): Node | undefined {
  const init = attr.getInitializer();
  if (init && Node.isJsxExpression(init)) return init.getExpression();
  return init;
}

export function stringValue(attr: JsxAttribute): string | undefined {
  const value = attrValue(attr);
  if (value && (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value))) {
    return value.getLiteralText();
  }
  return undefined;
}

export const isJsxValue = (node: Node | undefined): boolean =>
  node !== undefined &&
  (Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node) || Node.isJsxFragment(node));

export function meaningfulChildren(el: JsxTag): Node[] {
  if (!Node.isJsxElement(el)) return [];
  return el
    .getJsxChildren()
    .filter((child) => !(Node.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces()));
}

export function soleChild(el: JsxTag): { expr: boolean; text: string } | undefined {
  const kids = meaningfulChildren(el);
  const [only] = kids;
  if (kids.length !== 1 || !only) return undefined;
  if (Node.isJsxExpression(only)) {
    const inner = only.getExpression();
    return inner ? { expr: true, text: inner.getText() } : undefined;
  }
  if (Node.isJsxText(only)) {
    const text = only.getText().replace(/\s+/g, " ").trim();
    return text && !/[{}<>]/.test(text) ? { expr: false, text } : undefined;
  }
  return undefined;
}

export const childAsValue = (child: { expr: boolean; text: string }): string =>
  child.expr ? child.text : JSON.stringify(child.text);

export const childAsAttr = (child: { expr: boolean; text: string }): string =>
  child.expr ? `{${child.text}}` : JSON.stringify(child.text);

export function propertyKey(node: Node | undefined): string | undefined {
  if (!node || !Node.isPropertyAssignment(node)) return undefined;
  return node.getName().replace(/^["']|["']$/g, "");
}
