import { KIND_ALIASES } from "@glasshome/widget-contract";
import { type CallExpression, Node, type SourceFile, SyntaxKind } from "ts-morph";
import type { Hoist, ScopeFunction } from "./sdk-kit";
import { isReference, SDK } from "./sdk-kit";
import { asOperand } from "./solid-kit";
import type { ServiceCommand } from "./service-commands";
import { SERVICE_COMMANDS } from "./service-commands";
import { unwrapParens } from "./widget-kit";

const compact = (text: string) => text.replace(/\s+/g, "");

export function targetOk(target: Node, scope: ScopeFunction): boolean {
  const param = scope.getParameters()[0]?.getNameNode();
  const props = param && Node.isIdentifier(param) ? param.getText() : undefined;
  if (Node.isStringLiteral(target) || Node.isNoSubstitutionTemplateLiteral(target)) return true;
  const roots = target.getDescendantsOfKind(SyntaxKind.Identifier).filter((id) => {
    const parent = id.getParent();
    return !(Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id);
  });
  if (Node.isIdentifier(target)) roots.push(target);
  const calls = target.getDescendantsOfKind(SyntaxKind.CallExpression).length;
  return (
    roots.length > 0 && !calls && props !== undefined && roots.every((id) => id.getText() === props)
  );
}

const camel = (word: string) => word.replace(/_(\w)/g, (_m, c: string) => c.toUpperCase());
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function baseName(target: Node): string {
  if (Node.isStringLiteral(target) || Node.isNoSubstitutionTemplateLiteral(target)) {
    const id = target.getLiteralText().split(".").slice(1).join("_");
    const name = camel(id).replace(/[^A-Za-z0-9_$]/g, "");
    return /^[A-Za-z_$]/.test(name) ? name : "target";
  }
  let cur: Node = target;
  while (Node.isElementAccessExpression(cur) || Node.isNonNullExpression(cur)) {
    cur = cur.getExpression();
  }
  return Node.isPropertyAccessExpression(cur) ? cur.getName() : "target";
}

export interface Names {
  taken(name: string): boolean;
  claim(name: string): void;
}

export function chooseName(base: string, command: string, names: Names): string {
  const candidates = [base, `${base}${cap(command)}`];
  for (const name of candidates) if (!names.taken(name)) return name;
  for (let n = 2; ; n += 1) {
    const name = `${base}${cap(command)}${n}`;
    if (!names.taken(name)) return name;
  }
}

export function commandHoist(target: Node, command: string, name: string): Hoist {
  const text = target.getText();
  const init = compact(`useEntityCommand(()=>${text},"${command}")`);
  return {
    key: `command.${compact(text)}.${command}`,
    name,
    hook: { name: "useEntityCommand", module: SDK },
    statement: (bound, local) => `const ${bound} = ${local}(() => ${text}, "${command}");`,
    find: (_file, body, hooks) => {
      if (!Node.isBlock(body)) return undefined;
      for (const decl of body
        .getStatements()
        .filter(Node.isVariableStatement)
        .flatMap((s) => s.getDeclarations())) {
        const value = compact(decl.getInitializer()?.getText() ?? "");
        const hook = hooks.find((h) => value.startsWith(`${h}(`));
        if (
          hook &&
          value.replace(hook, "useEntityCommand") === init &&
          Node.isIdentifier(decl.getNameNode())
        ) {
          return decl.getName();
        }
      }
      return undefined;
    },
  };
}

export function scopeNames(scope: ScopeFunction, file: SourceFile, claimed: Set<string>): Names {
  return {
    taken: (name) =>
      claimed.has(name) ||
      !!file.getLocal(name) ||
      scope
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .some((id) => id.getText() === name && isReference(id)),
    claim: (name) => void claimed.add(name),
  };
}

/** The keys of a service-call data object with the node that gives each its value, undefined for a shape that is not plain keys. */
function dataKeys(object: Node | undefined): Map<string, Node> | undefined {
  const keys = new Map<string, Node>();
  if (object && !Node.isObjectLiteralExpression(object)) return undefined;
  for (const prop of object?.getProperties() ?? []) {
    if (Node.isPropertyAssignment(prop)) {
      const init = prop.getInitializer();
      if (init) keys.set(prop.getName(), init);
    } else if (Node.isShorthandPropertyAssignment(prop))
      keys.set(prop.getName(), prop.getNameNode());
    else return undefined;
  }
  return keys;
}

const wantedKeys = (row: ServiceCommand): string[] =>
  row.data === undefined
    ? []
    : typeof row.data === "string"
      ? [row.data]
      : [row.data.low, row.data.high];

export function rowFor(
  pair: string,
  data: Node | undefined,
): { row: ServiceCommand; keys: Map<string, Node> } | undefined {
  const rows = SERVICE_COMMANDS[pair];
  if (!rows) return undefined;
  const given = unwrapParens(data);
  const keys = dataKeys(given && given.getText() === "undefined" ? undefined : given);
  if (!keys) return undefined;
  const names = [...keys.keys()].filter((k) => !(k === "code" && rows[0]?.command === "arm"));
  for (const row of rows) {
    const want = wantedKeys(row);
    if (want.length === names.length && want.every((k) => names.includes(k))) return { row, keys };
  }
  return undefined;
}

function fixedArgument(row: ServiceCommand, keys: Map<string, Node>): string {
  if (typeof row.value === "object" && row.value !== null) {
    const mode = (row.value as { mode: string }).mode;
    const code = keys.get("code");
    return `{ mode: ${JSON.stringify(mode)}${code ? `, code: ${code.getText()}` : ""} }`;
  }
  return row.value === true ? "true" : "false";
}

function colourArgument(value: Node): string {
  const pair = unwrapParens(value);
  if (pair && Node.isArrayLiteralExpression(pair) && pair.getElements().length === 2) {
    const [h, s] = pair.getElements();
    return `{ h: ${h?.getText() ?? ""}, s: ${s?.getText() ?? ""} }`;
  }
  return `{ h: ${asOperand(value)}[0], s: ${asOperand(value)}[1] }`;
}

export function runArgument(row: ServiceCommand, keys: Map<string, Node>, name: string): string {
  if (row.toggle) return `!${name}.value()`;
  if (row.value !== undefined) return fixedArgument(row, keys);
  if (row.data === undefined) return "";
  if (typeof row.data !== "string") {
    return `{ low: ${keys.get(row.data.low)?.getText() ?? ""}, high: ${keys.get(row.data.high)?.getText() ?? ""} }`;
  }
  const value = keys.get(row.data);
  if (!value) return "";
  if (row.hs) return colourArgument(value);
  return row.scale ? `${asOperand(value)} * ${row.scale}` : value.getText();
}

export function kindOfTarget(file: SourceFile, target: Node): string | undefined {
  if (Node.isStringLiteral(target)) {
    const domain = target.getLiteralText().split(".")[0] ?? "";
    return KIND_ALIASES[domain] ?? domain;
  }
  const field = target.getText().match(/^props\.config\.(\w+)/)?.[1];
  if (!field) return undefined;
  for (const prop of file.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    if (prop.getName() !== field) continue;
    const init = prop.getInitializer();
    if (
      init &&
      Node.isCallExpression(init) &&
      /\.entit(y|ies)$/.test(init.getExpression().getText())
    ) {
      const arg = init.getArguments()[0];
      if (arg && Node.isStringLiteral(arg))
        return KIND_ALIASES[arg.getLiteralText()] ?? arg.getLiteralText();
    }
  }
  return undefined;
}

export const isCall = (node: Node | undefined): node is CallExpression =>
  node !== undefined && Node.isCallExpression(node);
