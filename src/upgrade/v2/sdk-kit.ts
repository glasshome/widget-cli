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
import type { Edit, rewriteFile } from "./solid-edit";

type ImportPlan = Parameters<Parameters<typeof rewriteFile>[3]>[1];

export const SDK = "@glasshome/widget-sdk";
const HASS = "@glasshome/widget-sdk/hass";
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

export function scopeFunction(node: Node): ScopeFunction | undefined {
  let found: ScopeFunction | undefined;
  for (let cur = node.getParent(); cur; cur = cur.getParent()) {
    if (isScopeFunction(cur) && entersTree(cur)) found = cur;
  }
  return found;
}

/** Every name `expr` reads is bound in `scope` itself or outside it, so a hoist to `scope` keeps it in reach. */
export function readsVisibleIn(expr: Node, scope: ScopeFunction): boolean {
  const ids = Node.isIdentifier(expr) ? [expr] : expr.getDescendantsOfKind(SyntaxKind.Identifier);
  return ids.filter(isReference).every((id) =>
    (id.getSymbol()?.getDeclarations() ?? []).every((decl) => {
      const owner = decl.getFirstAncestor(isScopeFunction);
      return (
        owner === undefined ||
        owner === scope ||
        !scope.containsRange(owner.getPos(), owner.getEnd())
      );
    }),
  );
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

export interface Hoist {
  key: string;
  beforeSite?: boolean;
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

function hookHoist(hook: { name: string; module: string }, name: string): Hoist {
  return {
    key: hook.name,
    name,
    hook,
    statement: (bound, local) => `const ${bound} = ${local}();`,
    find: (_file, body, hooks) => {
      const decl = hookDeclarations(body, hooks).find((d) => Node.isIdentifier(d.getNameNode()));
      return decl?.getName();
    },
  };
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

export const WIDGET: Hoist = hookHoist({ name: "useWidget", module: SDK }, "widget");
export const HOME: Hoist = hookHoist({ name: "useHome", module: SDK }, "home");
export const HASS_DOOR: Hoist = hookHoist({ name: "useHass", module: HASS }, "hass");
export const translation = (name: string): Hoist =>
  destructureHoist({ name: "useTranslation", module: SDK }, name);

const compact = (text: string) => text.replace(/\s+/g, "");

export function viewsHoist(kind: string): Hoist {
  const init = `useEntities({kind:"${kind}"})`;
  return {
    key: `views.${kind}`,
    name: `${kind}Views`,
    hook: { name: "useEntities", module: SDK },
    statement: (bound, local) => `const ${bound} = ${local}({ kind: "${kind}" });`,
    find: (_file, body, hooks) => {
      if (!Node.isBlock(body)) return undefined;
      for (const decl of body
        .getStatements()
        .filter(Node.isVariableStatement)
        .flatMap((s) => s.getDeclarations())) {
        const text = compact(decl.getInitializer()?.getText() ?? "");
        const hook = hooks.find((h) => text.startsWith(`${h}(`));
        if (
          hook &&
          text.replace(hook, "useEntities") === init &&
          Node.isIdentifier(decl.getNameNode())
        ) {
          return decl.getName();
        }
      }
      return undefined;
    },
  };
}

export function entityHoist(target: string): Hoist {
  const init = `useEntity(()=>${compact(target)})`;
  return {
    key: `entity.${compact(target)}`,
    beforeSite: true,
    name: "camera",
    hook: { name: "useEntity", module: SDK },
    statement: (bound, local) => `const ${bound} = ${local}<"camera">(() => ${target});`,
    find: (_file, body, hooks) => {
      if (!Node.isBlock(body)) return undefined;
      for (const decl of body
        .getStatements()
        .filter(Node.isVariableStatement)
        .flatMap((s) => s.getDeclarations())) {
        const text = compact(decl.getInitializer()?.getText() ?? "");
        const hook = hooks.find((h) => text.startsWith(`${h}(`) || text.startsWith(`${h}<`));
        if (
          hook &&
          text.replace(hook, "useEntity").replace('<"camera">', "") === init &&
          Node.isIdentifier(decl.getNameNode())
        ) {
          return decl.getName();
        }
      }
      return undefined;
    },
  };
}

function takenInScope(
  scope: ScopeFunction,
  file: SourceFile,
  name: string,
  shadow: readonly Node[] | undefined,
): boolean {
  if (!shadow && file.getLocal(name)) return true;
  return scope
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some((id) => id.getText() === name && isReference(id) && !shadow?.includes(id));
}

const indentIn = (node: Node): string => {
  const text = node.getSourceFile().getFullText();
  const start = node.getStart();
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart, start))?.[0] ?? "";
};

interface BindOptions {
  status?: Edit["status"];
  message?: string;
  shadow?: readonly Node[];
}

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

  private freshName(
    scope: ScopeFunction,
    hoist: Hoist,
    keys: ReadonlyMap<string, string>,
    options: BindOptions,
  ): string {
    const used = new Set(keys.values());
    let name = hoist.name;
    for (
      let n = 2;
      takenInScope(scope, this.file, name, options.shadow) || used.has(name);
      n += 1
    ) {
      name = `${hoist.name}${n}`;
    }
    return name;
  }

  /** The edit that declares `line` at the top of the scope's body, or before the statement holding `site`. */
  private insertion(
    site: Node,
    hoist: Hoist,
    scope: ScopeFunction,
    line: string,
    marked: Partial<Edit>,
  ): Edit | undefined {
    const body = scope.getBody();
    if (!body) return undefined;
    const holder = hoist.beforeSite
      ? site.getAncestors().find((a) => a.getParent() === body)
      : undefined;
    if (Node.isBlock(body) && holder) {
      return {
        start: holder.getStart(),
        end: holder.getStart(),
        text: `${line}\n${indentIn(holder)}`,
        ...marked,
      };
    }
    if (Node.isBlock(body)) {
      const first = body.getStatements()[0];
      const open = body.getStart() + 1;
      if (first === undefined || first.getStart() === open) return undefined;
      return { start: open, end: open, text: `\n${indentIn(first)}${line}`, ...marked };
    }
    const pad = indentIn(scope);
    const inner = `${pad}  `;
    return {
      start: body.getStart(),
      end: body.getEnd(),
      text: `{\n${inner}${line}\n${inner}return (${body.getText()});\n${pad}}`,
      ...marked,
    };
  }

  bind(site: Node, hoist: Hoist, options: BindOptions = {}): string | undefined {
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
    const name = this.freshName(scope, hoist, keys, options);
    const marked = {
      ...(options.status ? { status: options.status } : {}),
      ...(options.message === undefined ? {} : { message: options.message }),
    };
    const edit = this.insertion(site, hoist, scope, hoist.statement(name, hook), marked);
    if (!edit) return undefined;
    this.inserts.push(edit);
    keys.set(hoist.key, name);
    return name;
  }
}
