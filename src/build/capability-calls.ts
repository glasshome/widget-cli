import { existsSync } from "node:fs";
import { isKind } from "@glasshome/widget-contract";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type CallExpression,
  type Expression,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type ObjectLiteralExpression,
  Project,
  type SourceFile,
  ts,
} from "ts-morph";
import type { CommandCall, HomeRead } from "./derive-capabilities";
import { HOOK_READS } from "./vite/schema-guard";

const SDK = "@glasshome/widget-sdk";
const isSdkModule = (specifier: string | undefined) =>
  specifier === SDK || specifier === `${SDK}/hass`;

const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"];

const project = new Project({
  skipAddingFilesFromTsConfig: true,
  skipFileDependencyResolution: true,
  compilerOptions: {
    noLib: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  },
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

type Live = (node: Node) => boolean;

const topStatement = (node: Node): Node | undefined => {
  let at: Node | undefined = node;
  while (at && !Node.isSourceFile(at.getParent())) at = at.getParent();
  return at;
};

/** The top-level statement a top-level declaration sits in. */
function declaringStatement(decl: Node): Node | undefined {
  if (Node.isVariableDeclaration(decl)) {
    const statement = decl.getVariableStatement();
    return statement && Node.isSourceFile(statement.getParent()) ? statement : undefined;
  }
  return Node.isSourceFile(decl.getParent()) ? decl : undefined;
}

const isRoot = (statement: Node): boolean =>
  Node.isExportAssignment(statement) ||
  (Node.isExportable(statement) && statement.isExported()) ||
  !(
    Node.isVariableStatement(statement) ||
    Node.isFunctionDeclaration(statement) ||
    Node.isClassDeclaration(statement) ||
    Node.isImportDeclaration(statement) ||
    Node.isInterfaceDeclaration(statement) ||
    Node.isTypeAliasDeclaration(statement) ||
    Node.isEnumDeclaration(statement)
  );

function namedStatements(statement: Node): Node[] {
  return statement.getDescendantsOfKind(ts.SyntaxKind.Identifier).flatMap((id) => {
    const symbol = id.getSymbol();
    const target = symbol?.getAliasedSymbol() ?? symbol;
    return (target?.getDeclarations() ?? []).flatMap((decl) => {
      const next = declaringStatement(decl);
      return next ? [next] : [];
    });
  });
}

/** What the entry runs: its exports and effects, then every top-level declaration they name, across files. */
function reachable(entry: SourceFile | undefined): Live {
  const live = new Set<Node>();
  const queue: Node[] = entry ? entry.getStatements().filter(isRoot) : [];
  while (queue.length > 0) {
    const statement = queue.pop() as Node;
    if (live.has(statement)) continue;
    live.add(statement);
    queue.push(...namedStatements(statement).filter((next) => !live.has(next)));
  }
  return (node) => {
    const statement = topStatement(node);
    return statement !== undefined && live.has(statement);
  };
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
        isSdkModule(decl.getImportDeclaration().getModuleSpecifierValue()) &&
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

function settingsValue(definition: ObjectLiteralExpression): Node | undefined {
  const prop = definition.getProperty("settings");
  if (prop && Node.isPropertyAssignment(prop)) return unwrap(prop.getInitializer());
  if (prop && Node.isShorthandPropertyAssignment(prop)) {
    return prop
      .getValueSymbol()
      ?.getDeclarations()
      .find((decl) => Node.isVariableDeclaration(decl))
      ?.getInitializer();
  }
  return undefined;
}

function settingsOfCall(call: Node): ObjectLiteralExpression | undefined {
  const arg = Node.isCallExpression(call) ? unwrap(call.getArguments()[0]) : undefined;
  if (!arg || !Node.isObjectLiteralExpression(arg)) return undefined;
  const found = settingsValue(arg);
  const value = found && Node.isIdentifier(found) ? boundInitializer(found) : found;
  return value && Node.isObjectLiteralExpression(value) ? value : undefined;
}

function settingsOf(files: readonly SourceFile[]): ObjectLiteralExpression | undefined {
  for (const file of files) {
    for (const call of file.getDescendantsOfKind(ts.SyntaxKind.CallExpression)) {
      if (!isSdkCall(call, ["defineWidget"])) continue;
      const value = settingsOfCall(call);
      if (value) return value;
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

function fieldOf(
  target: Expression | undefined,
  firstEntity: () => string | null,
): { field: string | null; scope?: true } {
  const node = unwrap(target);
  if (!node) return { field: null };
  const direct = configKey(arrowBody(node));
  if (direct) return { field: direct };
  if (!Node.isIdentifier(node)) return { field: null };
  const bound = boundInitializer(node);
  if (isSdkCall(bound, ["useEntity", "useEntities"])) {
    return { field: configKey(arrowBody(bound.getArguments()[0])) };
  }
  const owner = firstParameterOf(node);
  return owner && isSheetCallback(owner) ? { field: firstEntity(), scope: true } : { field: null };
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

type Placer = (node: Node) => { file: string; line: number };

function propertyReads(file: SourceFile, place: Placer, live: Live): HomeRead[] {
  return file
    .getDescendantsOfKind(ts.SyntaxKind.PropertyAccessExpression)
    .filter((access) => isHookField(access.getName()) && isHomeFacts(access.getExpression()))
    .filter((access) => live(access))
    .map((access) => ({ field: access.getName() as keyof typeof HOOK_READS, ...place(access) }));
}

function elementReads(file: SourceFile, place: Placer, live: Live): HomeRead[] {
  const reads: HomeRead[] = [];
  for (const access of file.getDescendantsOfKind(ts.SyntaxKind.ElementAccessExpression)) {
    const arg = access.getArgumentExpression();
    if (!arg || !Node.isStringLiteral(arg) || !isHookField(arg.getLiteralValue())) continue;
    if (!isHomeFacts(access.getExpression()) || !live(access)) continue;
    reads.push({ field: arg.getLiteralValue() as keyof typeof HOOK_READS, ...place(access) });
  }
  return reads;
}

function bindingReads(file: SourceFile, place: Placer, live: Live): HomeRead[] {
  const reads: HomeRead[] = [];
  for (const pattern of file.getDescendantsOfKind(ts.SyntaxKind.ObjectBindingPattern)) {
    const decl = pattern.getParent();
    if (!Node.isVariableDeclaration(decl) || !isHomeFacts(decl.getInitializer())) continue;
    for (const element of pattern.getElements()) {
      const name = element.getPropertyNameNode()?.getText() ?? element.getName();
      if (isHookField(name) && live(element)) reads.push({ field: name, ...place(element) });
    }
  }
  return reads;
}

function readsIn(file: SourceFile, place: Placer, live: Live): HomeRead[] {
  return [
    ...propertyReads(file, place, live),
    ...elementReads(file, place, live),
    ...bindingReads(file, place, live),
  ];
}

function isHass(node: Node | undefined): boolean {
  const at = unwrap(node);
  if (!at) return false;
  if (isSdkCall(at, ["useHass"])) return true;
  return Node.isIdentifier(at) && isHass(boundInitializer(at));
}

function hassCallsIn(file: SourceFile, place: (node: Node) => Place, live: Live): Place[] {
  const found = file
    .getDescendantsOfKind(ts.SyntaxKind.PropertyAccessExpression)
    .filter((access) => access.getName() === "callService" && isHass(access.getExpression()))
    .filter((access) => live(access))
    .map(place);
  for (const pattern of file.getDescendantsOfKind(ts.SyntaxKind.ObjectBindingPattern)) {
    const decl = pattern.getParent();
    if (!Node.isVariableDeclaration(decl) || !isHass(decl.getInitializer())) continue;
    for (const element of pattern.getElements()) {
      const name = element.getPropertyNameNode()?.getText() ?? element.getName();
      if (name === "callService" && live(element)) found.push(place(element));
    }
  }
  return found;
}

interface Place {
  file: string;
  line: number;
}

const SHEET_PARTS = ["Section", "Row", "Control"];

function isSheetPart(element: JsxOpeningElement | JsxSelfClosingElement): boolean {
  const tag = element.getTagNameNode();
  if (!Node.isPropertyAccessExpression(tag) || !SHEET_PARTS.includes(tag.getName())) return false;
  return declarationsOf(tag.getExpression()).some(
    (decl) =>
      Node.isImportSpecifier(decl) &&
      decl.getName() === "Sheet" &&
      isSdkModule(decl.getImportDeclaration().getModuleSpecifierValue()),
  );
}

function domainsOf(element: JsxOpeningElement | JsxSelfClosingElement): string[] {
  return element
    .getAttributes()
    .flatMap((attribute) => attribute.getDescendantsOfKind(ts.SyntaxKind.StringLiteral))
    .map((literal) => literal.getLiteralValue().split(".")[0] as string)
    .filter(isKind);
}

/** Sheet parts that run commands on the entities they are handed; `domains` are the kinds named by literals. */
function sheetRowsIn(file: SourceFile, live: Live): { domains: string[] }[] {
  const found: { domains: string[] }[] = [];
  const elements = [
    ...file.getDescendantsOfKind(ts.SyntaxKind.JsxSelfClosingElement),
    ...file.getDescendantsOfKind(ts.SyntaxKind.JsxOpeningElement),
  ];
  for (const element of elements) {
    if (isSheetPart(element) && live(element)) found.push({ domains: domainsOf(element) });
  }
  return found;
}

export function parseCapabilityCalls(widgetDir: string): {
  calls: CommandCall[];
  reads: HomeRead[];
  hass: Place[];
  sheet: { domains: string[] }[];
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
  const live = reachable(files[0]);
  const calls: CommandCall[] = [];
  const reads: HomeRead[] = [];
  const hass: Place[] = [];
  const sheet: { domains: string[] }[] = [];
  for (const file of files) {
    for (const call of file.getDescendantsOfKind(ts.SyntaxKind.CallExpression)) {
      if (!isSdkCall(call, ["useEntityCommand"]) || !live(call)) continue;
      const [target, command] = call.getArguments();
      const word = unwrap(command);
      calls.push({
        ...fieldOf(target as Expression | undefined, firstEntity),
        command:
          word && (Node.isStringLiteral(word) || Node.isNoSubstitutionTemplateLiteral(word))
            ? word.getLiteralValue()
            : null,
        ...place(call),
      });
    }
    reads.push(...readsIn(file, place, live));
    hass.push(...hassCallsIn(file, place, live));
    sheet.push(...sheetRowsIn(file, live));
  }
  return { calls, reads, hass, sheet };
}
