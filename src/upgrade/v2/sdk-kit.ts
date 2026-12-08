import {
  type ArrowFunction,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Identifier,
  type MethodDeclaration,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import { importedAs } from "./ast";
import type { Edit, ImportPlan } from "./solid-edit";

export const SDK = "@glasshome/widget-sdk";
export const SYNC = "@glasshome/sync-layer";
export const SYNC_SOLID = "@glasshome/sync-layer/solid";
export const DATA_MODULES: readonly string[] = [SDK, SYNC, SYNC_SOLID];
export const UI_MODULES: readonly string[] = ["@glasshome/ui", "@glasshome/ui/solid"];

export type ScopeFunction =
  | ArrowFunction
  | FunctionExpression
  | FunctionDeclaration
  | MethodDeclaration;

function isScopeFunction(node: Node): node is ScopeFunction {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node)
  );
}

function nameOf(fn: ScopeFunction): string | undefined {
  if (!Node.isArrowFunction(fn)) {
    const own = fn.getName();
    if (own) return own;
  }
  const parent = fn.getParent();
  if (Node.isVariableDeclaration(parent)) return parent.getName();
  if (Node.isPropertyAssignment(parent)) return parent.getName();
  return undefined;
}

function entersTree(fn: ScopeFunction): boolean {
  const parent = fn.getParent();
  if (Node.isExportAssignment(parent)) return true;
  if (Node.isFunctionDeclaration(fn) && fn.isDefaultExport()) return true;
  if (Node.isPropertyAssignment(parent) && parent.getName() === "component") return true;
  const name = nameOf(fn);
  return name !== undefined && (/^[A-Z]/.test(name) || /^use[A-Z]/.test(name));
}

function scopeFunction(node: Node): ScopeFunction | undefined {
  let found: ScopeFunction | undefined;
  for (let cur = node.getParent(); cur; cur = cur.getParent()) {
    if (isScopeFunction(cur) && entersTree(cur)) found = cur;
  }
  return found;
}

export function isReference(id: Identifier): boolean {
  const parent = id.getParent();
  if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== id;
  if (Node.isPropertyAssignment(parent) || Node.isPropertySignature(parent)) {
    return parent.getNameNode() !== id;
  }
  if (Node.isJsxAttribute(parent)) return false;
  if (Node.isBindingElement(parent) && parent.getPropertyNameNode() === id) return false;
  return true;
}

export function boundToImport(id: Identifier): boolean {
  const decls = id.getSymbol()?.getDeclarations() ?? [];
  return decls.length === 0 || decls.every((d) => Node.isImportSpecifier(d));
}

export function localsOf(file: SourceFile, modules: readonly string[], name: string): string[] {
  return modules.flatMap((module) => importedAs(file, module, name));
}

export function importedCalls(
  file: SourceFile,
  modules: readonly string[],
  name: string,
): CallExpression[] {
  const locals = localsOf(file, modules, name);
  if (!locals.length) return [];
  return file.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const callee = call.getExpression();
    return Node.isIdentifier(callee) && locals.includes(callee.getText()) && boundToImport(callee);
  });
}

interface Hoist {
  key: string;
  name: string;
  hook: { name: string; module: string };
  statement(name: string, hook: string): string;
  find(file: SourceFile, body: Node, hooks: readonly string[]): string | undefined;
}

function hookDeclarations(body: Node, hooks: readonly string[]) {
  if (!Node.isBlock(body)) return [];
  return body
    .getStatements()
    .filter(Node.isVariableStatement)
    .flatMap((statement) => statement.getDeclarations())
    .filter((decl) => {
      const init = decl.getInitializer();
      return (
        init !== undefined &&
        Node.isCallExpression(init) &&
        hooks.includes(init.getExpression().getText())
      );
    });
}

function destructureHoist(hook: { name: string; module: string }, name: string): Hoist {
  return {
    key: `${hook.name}.${name}`,
    name,
    hook,
    statement: (bound, local) =>
      `const { ${bound === name ? name : `${name}: ${bound}`} } = ${local}();`,
    find: (_file, body, hooks) => {
      for (const decl of hookDeclarations(body, hooks)) {
        const pattern = decl.getNameNode();
        if (!Node.isObjectBindingPattern(pattern)) continue;
        for (const element of pattern.getElements()) {
          const key = element.getPropertyNameNode()?.getText() ?? element.getName();
          if (key === name && Node.isIdentifier(element.getNameNode())) return element.getName();
        }
      }
      return undefined;
    },
  };
}

export const translation = (name: string): Hoist =>
  destructureHoist({ name: "useTranslation", module: SDK }, name);

function takenInScope(scope: ScopeFunction, file: SourceFile, name: string): boolean {
  if (file.getLocal(name)) return true;
  return scope
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some((id) => id.getText() === name && isReference(id));
}

const indentIn = (node: Node): string => {
  const text = node.getSourceFile().getFullText();
  const start = node.getStart();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, start))?.[0] ?? "";
};

export class Hoister {
  private readonly planned = new Map<ScopeFunction, Map<string, string>>();
  private readonly inserts: Edit[] = [];

  constructor(
    private readonly file: SourceFile,
    private readonly imports: ImportPlan,
  ) {}

  edits(): Edit[] {
    return this.inserts;
  }

  bind(site: Node, hoist: Hoist): string | undefined {
    const scope = scopeFunction(site);
    const body = scope?.getBody();
    if (!scope || !body) return undefined;
    const keys = this.planned.get(scope) ?? new Map<string, string>();
    this.planned.set(scope, keys);
    const known = keys.get(hoist.key);
    if (known) return known;
    const hooks = localsOf(this.file, [hoist.hook.module], hoist.hook.name);
    const have = hoist.find(this.file, body, hooks);
    if (have) return have;
    const hook = this.imports.local(hoist.hook.name, [hoist.hook.module], hoist.hook.module);
    if (hook === undefined) return undefined;
    const used = new Set(keys.values());
    let name = hoist.name;
    for (let n = 2; takenInScope(scope, this.file, name) || used.has(name); n += 1) {
      name = `${hoist.name}${n}`;
    }
    const line = hoist.statement(name, hook);
    if (Node.isBlock(body)) {
      const first = body.getStatements()[0];
      const open = body.getStart() + 1;
      if (first === undefined || first.getStart() === open) return undefined;
      this.inserts.push({ start: open, end: open, text: `\n${indentIn(first)}${line}` });
    } else {
      const pad = indentIn(scope);
      const inner = `${pad}  `;
      this.inserts.push({
        start: body.getStart(),
        end: body.getEnd(),
        text: `{\n${inner}${line}\n${inner}return (${body.getText()});\n${pad}}`,
      });
    }
    keys.set(hoist.key, name);
    return name;
  }
}
