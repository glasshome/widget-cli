import { existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type CallExpression,
  type Expression,
  Node,
  type ObjectLiteralExpression,
  Project,
  type SourceFile,
  ts,
} from "ts-morph";
import type { CommandCall, HomeRead } from "./derive-capabilities";
import { HOOK_READS } from "./vite/schema-guard";

const SDK = "@glasshome/widget-sdk";
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"];

const project = new Project({
  skipAddingFilesFromTsConfig: true,
  skipFileDependencyResolution: true,
  compilerOptions: { noLib: true, types: [], jsx: ts.JsxEmit.Preserve, allowJs: true },
});

function resolveRelative(from: string, specifier: string, root: string): string | null {
  const base = resolve(dirname(from), specifier);
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => `${base}${ext}`),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ];
  const found = candidates.find((path) => /\.[jt]sx?$/.test(path) && existsSync(path));
  return found !== undefined && found.startsWith(root + sep) ? found : null;
}

function importsOf(file: SourceFile): string[] {
  const specifiers = [
    ...file.getImportDeclarations().map((d) => d.getModuleSpecifierValue()),
    ...file.getExportDeclarations().flatMap((d) => d.getModuleSpecifierValue() ?? []),
    ...file
      .getDescendantsOfKind(ts.SyntaxKind.CallExpression)
      .filter((call) => call.getExpression().getKind() === ts.SyntaxKind.ImportKeyword)
      .flatMap((call) => {
        const arg = call.getArguments()[0];
        return arg && Node.isStringLiteral(arg) ? [arg.getLiteralValue()] : [];
      }),
  ];
  return specifiers.filter((specifier) => specifier.startsWith("."));
}

function closureOf(widgetDir: string, root: string): SourceFile[] {
  const entry = EXTENSIONS.map((ext) => join(widgetDir, `index${ext}`)).find(existsSync);
  const files: SourceFile[] = [];
  const seen = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    const file = project.addSourceFileAtPath(path);
    file.refreshFromFileSystemSync();
    files.push(file);
    for (const specifier of importsOf(file)) {
      const next = resolveRelative(path, specifier, root);
      if (next) visit(next);
    }
  };
  if (entry) visit(entry);
  return files;
}

const unwrap = (node: Node | undefined): Node | undefined => {
  let at = node;
  while (
    at &&
    (Node.isParenthesizedExpression(at) || Node.isAsExpression(at) || Node.isNonNullExpression(at))
  ) {
    at = at.getExpression();
  }
  return at;
};

const declarationsOf = (node: Node): Node[] => node.getSymbol()?.getDeclarations() ?? [];

function isSdkName(callee: Node, names: readonly string[]): boolean {
  if (Node.isIdentifier(callee)) {
    return declarationsOf(callee).some(
      (decl) =>
        Node.isImportSpecifier(decl) &&
        decl.getImportDeclaration().getModuleSpecifierValue() === SDK &&
        names.includes(decl.getName()),
    );
  }
  if (Node.isPropertyAccessExpression(callee) && names.includes(callee.getName())) {
    return declarationsOf(callee.getExpression()).some(
      (decl) =>
        Node.isNamespaceImport(decl) &&
        decl.getFirstAncestorByKind(ts.SyntaxKind.ImportDeclaration)?.getModuleSpecifierValue() ===
          SDK,
    );
  }
  return false;
}

const isSdkCall = (node: Node | undefined, names: readonly string[]): node is CallExpression =>
  node !== undefined && Node.isCallExpression(node) && isSdkName(node.getExpression(), names);

const boundInitializer = (identifier: Node): Node | undefined => {
  for (const decl of declarationsOf(identifier)) {
    if (Node.isVariableDeclaration(decl)) return unwrap(decl.getInitializer());
  }
  return undefined;
};

function firstParameterOf(identifier: Node): Node | undefined {
  const decl = declarationsOf(identifier).find((decl) => Node.isParameterDeclaration(decl));
  const owner = decl?.getParent();
  return decl && owner && Node.isParametered(owner) && owner.getParameters()[0] === decl
    ? owner
    : undefined;
}

/** `X` for `p.config.X` where `p` is a function's first parameter. */
function configKey(expression: Node | undefined): string | null {
  const node = unwrap(expression);
  if (!node || !Node.isPropertyAccessExpression(node)) return null;
  const config = node.getExpression();
  if (!Node.isPropertyAccessExpression(config) || config.getName() !== "config") return null;
  const owner = config.getExpression();
  return Node.isIdentifier(owner) && firstParameterOf(owner) ? node.getName() : null;
}

const arrowBody = (node: Node | undefined): Node | undefined => {
  const arrow = unwrap(node);
  return arrow && Node.isArrowFunction(arrow) && arrow.getParameters().length === 0
    ? arrow.getBody()
    : undefined;
};

function isSheetCallback(owner: Node): boolean {
  const parent = owner.getParent();
  if (Node.isPropertyAssignment(parent)) return parent.getName() === "sheet";
  return (
    Node.isJsxExpression(parent) &&
    Node.isJsxAttribute(parent.getParent()) &&
    (parent.getParent() as import("ts-morph").JsxAttribute).getNameNode().getText() === "sheet"
  );
}

function settingsOf(files: readonly SourceFile[]): ObjectLiteralExpression | undefined {
  for (const file of files) {
    for (const call of file.getDescendantsOfKind(ts.SyntaxKind.CallExpression)) {
      if (!isSdkCall(call, ["defineWidget"])) continue;
      const arg = unwrap(call.getArguments()[0]);
      if (!arg || !Node.isObjectLiteralExpression(arg)) continue;
      const prop = arg.getProperty("settings");
      let value: Node | undefined;
      if (prop && Node.isPropertyAssignment(prop)) value = unwrap(prop.getInitializer());
      else if (prop && Node.isShorthandPropertyAssignment(prop)) {
        value = prop
          .getValueSymbol()
          ?.getDeclarations()
          .find((decl) => Node.isVariableDeclaration(decl))
          ?.getInitializer();
      }
      if (value && Node.isIdentifier(value)) value = boundInitializer(value);
      if (value && Node.isObjectLiteralExpression(value)) return value;
    }
  }
  return undefined;
}

function firstEntityField(settings: ObjectLiteralExpression | undefined): string | null {
  for (const prop of settings?.getProperties() ?? []) {
    if (!Node.isPropertyAssignment(prop)) continue;
    const value = unwrap(prop.getInitializer());
    if (
      value &&
      Node.isCallExpression(value) &&
      /\.entit(y|ies)$/.test(value.getExpression().getText())
    ) {
      return prop.getName();
    }
  }
  return null;
}

function fieldOf(target: Expression | undefined, firstEntity: () => string | null): string | null {
  const node = unwrap(target);
  if (!node) return null;
  const direct = configKey(arrowBody(node));
  if (direct) return direct;
  if (!Node.isIdentifier(node)) return null;
  const bound = boundInitializer(node);
  if (isSdkCall(bound, ["useEntity", "useEntities"]))
    return configKey(arrowBody(bound.getArguments()[0]));
  const owner = firstParameterOf(node);
  return owner && isSheetCallback(owner) ? firstEntity() : null;
}

function isHomeAccessor(node: Node | undefined): boolean {
  const at = unwrap(node);
  if (!at) return false;
  if (isSdkCall(at, ["useHome"])) return true;
  return Node.isIdentifier(at) && isHomeAccessor(boundInitializer(at));
}

function isHomeFacts(node: Node | undefined): boolean {
  const at = unwrap(node);
  if (!at) return false;
  if (Node.isCallExpression(at) && at.getArguments().length === 0) {
    return isHomeAccessor(at.getExpression());
  }
  return Node.isIdentifier(at) && isHomeFacts(boundInitializer(at));
}

const isHookField = (name: string): name is keyof typeof HOOK_READS =>
  Object.hasOwn(HOOK_READS, name);

function readsIn(
  file: SourceFile,
  place: (node: Node) => { file: string; line: number },
): HomeRead[] {
  const reads: HomeRead[] = [];
  for (const access of file.getDescendantsOfKind(ts.SyntaxKind.PropertyAccessExpression)) {
    const name = access.getName();
    if (isHookField(name) && isHomeFacts(access.getExpression())) {
      reads.push({ field: name, ...place(access) });
    }
  }
  for (const access of file.getDescendantsOfKind(ts.SyntaxKind.ElementAccessExpression)) {
    const arg = access.getArgumentExpression();
    if (
      arg &&
      Node.isStringLiteral(arg) &&
      isHookField(arg.getLiteralValue()) &&
      isHomeFacts(access.getExpression())
    ) {
      reads.push({ field: arg.getLiteralValue() as keyof typeof HOOK_READS, ...place(access) });
    }
  }
  for (const pattern of file.getDescendantsOfKind(ts.SyntaxKind.ObjectBindingPattern)) {
    const decl = pattern.getParent();
    if (!Node.isVariableDeclaration(decl) || !isHomeFacts(decl.getInitializer())) continue;
    for (const element of pattern.getElements()) {
      const name = element.getPropertyNameNode()?.getText() ?? element.getName();
      if (isHookField(name)) reads.push({ field: name, ...place(element) });
    }
  }
  return reads;
}

export function parseCapabilityCalls(widgetDir: string): {
  calls: CommandCall[];
  reads: HomeRead[];
} {
  const root = resolve(widgetDir, "../..");
  const files = closureOf(resolve(widgetDir), root);
  const place = (node: Node) => ({
    file: relative(root, node.getSourceFile().getFilePath()).split(sep).join("/"),
    line: node.getStartLineNumber(),
  });
  let first: string | null | undefined;
  const firstEntity = () =>
    first === undefined ? (first = firstEntityField(settingsOf(files))) : first;
  const calls: CommandCall[] = [];
  const reads: HomeRead[] = [];
  for (const file of files) {
    for (const call of file.getDescendantsOfKind(ts.SyntaxKind.CallExpression)) {
      if (!isSdkCall(call, ["useEntityCommand"])) continue;
      const [target, command] = call.getArguments();
      const word = unwrap(command);
      calls.push({
        field: fieldOf(target as Expression | undefined, firstEntity),
        command:
          word && (Node.isStringLiteral(word) || Node.isNoSubstitutionTemplateLiteral(word))
            ? word.getLiteralValue()
            : null,
        ...place(call),
      });
    }
    reads.push(...readsIn(file, place));
  }
  return { calls, reads };
}
