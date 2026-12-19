import { Node, Project, type SourceFile, SyntaxKind } from "ts-morph";

export interface TCall {
  line: number;
  key: string | null;
}

const SDK = "@glasshome/widget-sdk";

const project = new Project({ useInMemoryFileSystem: true, skipAddingFilesFromTsConfig: true });

interface SdkNames {
  hooks: Set<string>;
  namespaces: Set<string>;
}

const isUseTranslation = (node: Node | undefined, sdk: SdkNames): boolean => {
  if (node === undefined || !Node.isCallExpression(node)) return false;
  const callee = node.getExpression();
  if (Node.isIdentifier(callee)) return sdk.hooks.has(callee.getText());
  return (
    Node.isPropertyAccessExpression(callee) &&
    callee.getName() === "useTranslation" &&
    sdk.namespaces.has(callee.getExpression().getText())
  );
};

interface Scope {
  sdk: SdkNames;
  functions: Set<string>;
  translators: Set<string>;
}

function readImports(file: SourceFile, scope: Scope) {
  for (const decl of file.getImportDeclarations()) {
    if (decl.getModuleSpecifierValue() !== SDK) continue;
    const namespace = decl.getNamespaceImport();
    if (namespace) scope.sdk.namespaces.add(namespace.getText());
    for (const spec of decl.getNamedImports()) {
      const local = spec.getAliasNode()?.getText() ?? spec.getName();
      if (spec.getName() === "t") scope.functions.add(local);
      if (spec.getName() === "useTranslation") scope.sdk.hooks.add(local);
    }
  }
}

function readTranslators(file: SourceFile, scope: Scope) {
  for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    if (!isUseTranslation(decl.getInitializer(), scope.sdk)) continue;
    const name = decl.getNameNode();
    if (Node.isIdentifier(name)) scope.translators.add(name.getText());
    else if (Node.isObjectBindingPattern(name)) {
      for (const element of name.getElements()) {
        const source = element.getPropertyNameNode()?.getText() ?? element.getName();
        if (source === "t") scope.functions.add(element.getName());
      }
    }
  }
}

function isTranslatorCall(callee: Node, scope: Scope): boolean {
  if (Node.isIdentifier(callee)) return scope.functions.has(callee.getText());
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "t") return false;
  const owner = callee.getExpression();
  return scope.translators.has(owner.getText()) || isUseTranslation(owner, scope.sdk);
}

const literalKey = (arg: Node | undefined): string | null =>
  arg && (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))
    ? arg.getLiteralValue()
    : null;

export function parseTCalls(fileName: string, text: string): TCall[] {
  const file = project.createSourceFile(fileName, text, { overwrite: true });
  const scope: Scope = {
    sdk: { hooks: new Set(), namespaces: new Set() },
    functions: new Set(),
    translators: new Set(),
  };
  readImports(file, scope);
  readTranslators(file, scope);
  return file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => isTranslatorCall(call.getExpression(), scope))
    .map((call) => ({
      line: call.getStartLineNumber(),
      key: literalKey(call.getArguments()[0]),
    }));
}
