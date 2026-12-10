import { existsSync } from "node:fs";
import { isKind } from "@glasshome/widget-contract";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type CallExpression,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  Node,
  type ObjectLiteralExpression,
  Project,
  type SourceFile,
  ts,
} from "ts-morph";
import {
  boundInitializer,
  isSdkCall,
  isSdkModule,
  type Reach,
  reachOf,
  unwrap,
} from "./command-targets";
import type { CommandCall, HomeRead } from "./derive-capabilities";
import { HOOK_READS } from "./vite/schema-guard";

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

const declarationsOf = (node: Node): Node[] => node.getSymbol()?.getDeclarations() ?? [];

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

/** One call per field the target reaches, the scope's first entity, and a loose call when part of it is unseen. */
function targetsOf(
  reach: Reach,
  firstEntity: () => string | null,
): { field: string | null; scope?: true }[] {
  const found: { field: string | null; scope?: true }[] = [...reach.fields].map((field) => ({
    field,
  }));
  if (reach.scope) found.push({ field: firstEntity(), scope: true });
  if (reach.unseen || found.length === 0) found.push({ field: null });
  return found;
}

function literalWord(node: Node | undefined): string | null {
  const word = unwrap(node);
  return word && (Node.isStringLiteral(word) || Node.isNoSubstitutionTemplateLiteral(word))
    ? word.getLiteralValue()
    : null;
}

/** The kind a `useEntities({ kind })` query names, plain or as an accessor. */
function queryKind(call: CallExpression): string | undefined {
  const arg = unwrap(call.getArguments()[0]);
  const body = arg && Node.isArrowFunction(arg) ? unwrap(arg.getBody()) : arg;
  if (!body || !Node.isObjectLiteralExpression(body)) return undefined;
  const prop = body.getProperty("kind");
  const value = Node.isPropertyAssignment(prop) ? unwrap(prop.getInitializer()) : undefined;
  return value && Node.isStringLiteral(value) && isKind(value.getLiteralValue())
    ? value.getLiteralValue()
    : undefined;
}

export function parseCapabilityCalls(widgetDir: string): {
  calls: CommandCall[];
  reads: HomeRead[];
  hass: Place[];
  sheet: { domains: string[] }[];
  queries: string[];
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
  const closure = new Set(files);
  const inClosure = (node: Node) => closure.has(node.getSourceFile());
  const calls: CommandCall[] = [];
  const reads: HomeRead[] = [];
  const hass: Place[] = [];
  const sheet: { domains: string[] }[] = [];
  const queries: string[] = [];
  const commandCall = (call: CallExpression): CommandCall[] => {
    const [arg, word] = call.getArguments();
    const command = literalWord(word);
    return targetsOf(reachOf(arg, inClosure), firstEntity).map((target) => ({
      ...target,
      command,
      ...place(call),
    }));
  };
  for (const file of files) {
    const liveCalls = file.getDescendantsOfKind(ts.SyntaxKind.CallExpression).filter(live);
    for (const call of liveCalls) {
      const kind = isSdkCall(call, ["useEntities"]) ? queryKind(call) : undefined;
      if (kind !== undefined && !queries.includes(kind)) queries.push(kind);
      if (isSdkCall(call, ["useEntityCommand"])) calls.push(...commandCall(call));
    }
    reads.push(...readsIn(file, place, live));
    hass.push(...hassCallsIn(file, place, live));
    sheet.push(...sheetRowsIn(file, live));
  }
  return { calls, reads, hass, sheet, queries };
}
