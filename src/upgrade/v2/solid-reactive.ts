import { type CallExpression, Node } from "ts-morph";
import { typeNameIs } from "./ast";
import { isComponentFunction } from "./solid-kit";

const SIGNAL_MAKERS = new Set(["createSignal", "createOptimistic"]);
const STORE_MAKERS = new Set(["createStore", "createOptimisticStore"]);
const MEMO_MAKERS = new Set(["createMemo", "createDeferred"]);

interface Binding {
  maker: string;
  index: number;
}

function bindingOf(node: Node): Binding | undefined {
  for (const decl of node.getSymbol()?.getDeclarations() ?? []) {
    if (Node.isBindingElement(decl)) {
      const pattern = decl.getParent();
      const owner = pattern.getParent();
      const init = Node.isVariableDeclaration(owner) ? owner.getInitializer() : undefined;
      const callee = init && Node.isCallExpression(init) ? init.getExpression() : undefined;
      if (Node.isArrayBindingPattern(pattern) && callee && Node.isIdentifier(callee)) {
        return { maker: callee.getText(), index: pattern.getElements().indexOf(decl) };
      }
    }
    if (Node.isVariableDeclaration(decl)) {
      const init = decl.getInitializer();
      const callee = init && Node.isCallExpression(init) ? init.getExpression() : undefined;
      if (callee && Node.isIdentifier(callee)) return { maker: callee.getText(), index: -1 };
    }
  }
  return undefined;
}

export function isAccessorCall(call: CallExpression): boolean {
  if (call.getArguments().length) return false;
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee) && !Node.isPropertyAccessExpression(callee)) return false;
  if (typeNameIs(callee, ["Accessor"])) return true;
  const binding = Node.isIdentifier(callee) ? bindingOf(callee) : undefined;
  return (
    binding !== undefined &&
    ((SIGNAL_MAKERS.has(binding.maker) && binding.index === 0) ||
      (MEMO_MAKERS.has(binding.maker) && binding.index === -1))
  );
}

export function isSetterCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee)) return false;
  if (typeNameIs(callee, ["Setter", "SetStoreFunction"])) return true;
  const binding = bindingOf(callee);
  return (
    binding !== undefined &&
    binding.index === 1 &&
    (SIGNAL_MAKERS.has(binding.maker) || STORE_MAKERS.has(binding.maker))
  );
}

export function isStoreOrProps(node: Node): boolean {
  if (!Node.isIdentifier(node)) return false;
  if (typeNameIs(node, ["Store"])) return true;
  const binding = bindingOf(node);
  if (binding && STORE_MAKERS.has(binding.maker) && binding.index === 0) return true;
  return (node.getSymbol()?.getDeclarations() ?? []).some((decl) => {
    if (!Node.isParameterDeclaration(decl)) return false;
    const fn = decl.getParent();
    const hasParameters =
      Node.isArrowFunction(fn) || Node.isFunctionExpression(fn) || Node.isFunctionDeclaration(fn);
    return hasParameters && fn.getParameters()[0] === decl && isComponentFunction(fn);
  });
}
