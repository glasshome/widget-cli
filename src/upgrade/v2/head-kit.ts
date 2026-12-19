import { KIND_ALIASES, ON_MEANING } from "@glasshome/widget-contract";
import {
  type BinaryExpression,
  type CallExpression,
  type JsxAttribute,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { attrValue, type JsxTag } from "./jsx-tools";
import { importedCalls, SDK } from "./sdk-kit";
import { unwrapParens } from "./widget-kit";

export interface FirstEntity {
  field: string;
  kind: string | undefined;
}

export function firstEntity(file: SourceFile): FirstEntity | undefined {
  for (const prop of file.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    const init = prop.getInitializer();
    if (!init || !Node.isCallExpression(init)) continue;
    if (!/\.entit(y|ies)$/.test(init.getExpression().getText())) continue;
    const arg = init.getArguments()[0];
    const word = arg && Node.isStringLiteral(arg) ? arg.getLiteralText() : undefined;
    return {
      field: prop.getName(),
      kind: word === undefined ? undefined : (KIND_ALIASES[word] ?? word),
    };
  }
  return undefined;
}

export const valueText = (attr: JsxAttribute | undefined): string | undefined =>
  attr ? attrValue(attr)?.getText() : undefined;

function readsFirst(file: SourceFile, node: Node | undefined, field: string): boolean {
  let cur = unwrapParens(node);
  while (cur && (Node.isElementAccessExpression(cur) || Node.isNonNullExpression(cur))) {
    cur = unwrapParens(cur.getExpression());
  }
  if (!cur || !Node.isCallExpression(cur) || cur.getArguments().length) return false;
  const callee = cur.getExpression();
  if (!Node.isIdentifier(callee)) return false;
  const decl = file
    .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
    .find((d) => d.getName() === callee.getText());
  const init = decl?.getInitializer();
  if (!init || !Node.isCallExpression(init)) return false;
  const hooks = [
    ...importedCalls(file, [SDK], "useEntity"),
    ...importedCalls(file, [SDK], "useEntities"),
  ];
  if (!hooks.includes(init)) return false;
  const arg = init.getArguments()[0];
  const body = arg && Node.isArrowFunction(arg) ? arg.getBody().getText() : undefined;
  return body === `props.config.${field}`;
}

function callActive(file: SourceFile, node: CallExpression, info: FirstEntity) {
  const callee = node.getExpression();
  if (Node.isIdentifier(callee) && callee.getText() === "isOpen" && !node.getArguments().length) {
    return info.kind === "cover" || info.kind === "valve" ? "open" : undefined;
  }
  const names = importedCalls(file, [SDK], "isEntityActive");
  return names.includes(node) && readsFirst(file, node.getArguments()[0], info.field)
    ? "same"
    : undefined;
}

function stateActive(file: SourceFile, node: BinaryExpression, info: FirstEntity) {
  if (node.getOperatorToken().getText() !== "===") return undefined;
  const left = node.getLeft();
  const right = node.getRight();
  const meaning = info.kind ? (ON_MEANING as Record<string, unknown>)[info.kind] : undefined;
  const same =
    Array.isArray(meaning) &&
    meaning.length === 1 &&
    Node.isStringLiteral(right) &&
    right.getLiteralText() === meaning[0] &&
    Node.isPropertyAccessExpression(left) &&
    left.getName() === "state" &&
    readsFirst(file, left.getExpression(), info.field);
  return same ? "same" : undefined;
}

export function sameActive(
  file: SourceFile,
  expr: Node,
  info: FirstEntity,
): "same" | "open" | undefined {
  const node = unwrapParens(expr);
  if (!node) return undefined;
  if (Node.isCallExpression(node)) return callActive(file, node, info);
  if (Node.isPropertyAccessExpression(node) && node.getName() === "on") {
    return readsFirst(file, node.getExpression(), info.field) ? "same" : undefined;
  }
  return Node.isBinaryExpression(node) ? stateActive(file, node, info) : undefined;
}

export function chainKinds(expr: Node, manifestName: string | undefined): string[] | undefined {
  const parts: Node[] = [];
  const walk = (node: Node): void => {
    const inner = unwrapParens(node) ?? node;
    if (
      Node.isBinaryExpression(inner) &&
      ["||", "??"].includes(inner.getOperatorToken().getText())
    ) {
      walk(inner.getLeft());
      walk(inner.getRight());
    } else parts.push(inner);
  };
  walk(expr);
  const kinds = parts.map((part) => {
    const text = part.getText();
    if (text === "props.config.title") return "title";
    if (/^[\w.]+\(\)(\?\.|\.)?\[0\](\?\.|\.)(name|friendlyName)$/.test(text)) return "entity";
    if (
      Node.isStringLiteral(part) &&
      manifestName !== undefined &&
      part.getLiteralText() === manifestName
    ) {
      return "name";
    }
    return "";
  });
  const order = ["title", "entity", "name"];
  const ranks = kinds.map((k) => order.indexOf(k));
  const rising = ranks.every((rank, i) => rank >= 0 && (i === 0 || rank > (ranks[i - 1] ?? -1)));
  return rising ? kinds : undefined;
}

export const isTag = (node: Node): node is JsxTag =>
  Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node);
