import { relative, sep } from "node:path";
import type { Identifier, ImportDeclaration, Node, SourceFile } from "ts-morph";
import type { RuleContext, RuleHit } from "./engine";

export function localReferences(name: Identifier): Node[] {
  const file = name.getSourceFile();
  return name.findReferencesAsNodes().filter((ref) => ref.getSourceFile() === file);
}

export function isTestFile(ctx: RuleContext, file: SourceFile): boolean {
  const path = relative(ctx.root, file.getFilePath()).split(sep).join("/");
  return /(^|\/)(tests?|__tests__)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

const anchors = new WeakMap<RuleHit, Node>();

export function siteHit(
  ctx: RuleContext,
  file: SourceFile,
  rule: RuleHit["rule"],
  node: Node,
  status: RuleHit["status"],
  message?: string,
  fix?: string,
): RuleHit {
  const hit: RuleHit = {
    rule,
    file: relative(ctx.root, file.getFilePath()).split(sep).join("/"),
    line: node.getStartLineNumber(),
    status,
    ...(message === undefined ? {} : { message }),
    ...(fix === undefined ? {} : { fix }),
  };
  anchors.set(hit, node);
  return hit;
}

export function anchorOf(hit: RuleHit): Node | undefined {
  return anchors.get(hit);
}

function declarationsOf(file: SourceFile, module: string): ImportDeclaration[] {
  return file.getImportDeclarations().filter((d) => d.getModuleSpecifierValue() === module);
}

export function importedAs(file: SourceFile, module: string, name: string): string[] {
  return declarationsOf(file, module).flatMap((d) =>
    d
      .getNamedImports()
      .filter((n) => n.getName() === name)
      .map((n) => n.getAliasNode()?.getText() ?? n.getName()),
  );
}

export function dropImport(file: SourceFile, module: string, name: string): void {
  for (const decl of declarationsOf(file, module)) {
    for (const named of decl.getNamedImports()) if (named.getName() === name) named.remove();
    if (!decl.getNamedImports().length && !decl.getDefaultImport() && !decl.getNamespaceImport()) {
      decl.remove();
    }
  }
}

export function addImport(file: SourceFile, module: string, name: string, type = false): void {
  if (importedAs(file, module, name).length) return;
  const target = declarationsOf(file, module).find((d) => !d.getNamespaceImport());
  if (target) {
    target.addNamedImport({ name, isTypeOnly: type && !target.isTypeOnly() });
    return;
  }
  const last = file.getImportDeclarations().at(-1);
  file.insertImportDeclaration(last ? file.getStatements().indexOf(last) + 1 : 0, {
    moduleSpecifier: module,
    namedImports: [{ name }],
    isTypeOnly: type,
  });
}

export function typeNameIs(node: Node, names: readonly string[]): boolean {
  const text = node.getType().getText(node);
  return names.some((name) => text === name || text.startsWith(`${name}<`));
}
