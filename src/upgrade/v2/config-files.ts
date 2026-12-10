import { type CallExpression, Node, Project, type SourceFile, SyntaxKind } from "ts-morph";
import cli from "../../../package.json";
import { renderScaffold } from "../../scaffold/render";
import type { RuleId } from "../rules";
import type { RuleContext, RuleHit, RuleImpl } from "./engine";
import { isRecord, lineOf, plainHit } from "./project";

const SOLID_1_PLUGIN = "vite-plugin-solid";
const SOLID_2_PLUGIN = "@solidjs/vite-plugin";
const CONFIG_EXTENSIONS = ["ts", "mts", "js", "mjs"];
const TEMPLATE_TSCONFIG = {
  compilerOptions: {
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "bundler",
    jsx: "preserve",
    jsxImportSource: "solid-js",
    strict: true,
    verbatimModuleSyntax: true,
    skipLibCheck: true,
    noEmit: true,
  },
  include: ["src"],
};
const TEMPLATE_VITE = `import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { glasshomeWidgets } from "@glasshome/widget-sdk/vite";

export default defineConfig({
  // delegateEvents: false — widgets render inside closed shadow roots where Solid's
  // document-level event delegation never sees the target, so onClick/onInput handlers
  // silently do nothing once published. Direct listeners work everywhere.
  plugins: [solid({ solid: { delegateEvents: false } }), ...glasshomeWidgets()],
});`;
const VITEST_DEDUPE = ["@solidjs/web", "@solidjs/signals"];

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

export const tsconfigRule: RuleImpl = {
  project(_root, ctx) {
    const text = ctx.read("tsconfig.json");
    if (text === null) return [];
    let parsed: unknown;
    try {
      parsed = Bun.JSONC.parse(text);
    } catch {
      return [];
    }
    if (Bun.deepEquals(parsed, TEMPLATE_TSCONFIG)) {
      ctx.write(
        "tsconfig.json",
        renderScaffold({ name: "x", description: "" })["tsconfig.json"] ?? text,
      );
      return [plainHit("P-tsconfig", "tsconfig.json", 1, "done")];
    }
    const options = isRecord(parsed) ? parsed.compilerOptions : undefined;
    if (!isRecord(options) || options.jsxImportSource !== "solid-js") return [];
    const next = text.replace(/("jsxImportSource"\s*:\s*)"solid-js"/, '$1"@solidjs/web"');
    ctx.write("tsconfig.json", next);
    return [plainHit("P-tsconfig", "tsconfig.json", lineOf(next, '"jsxImportSource"'), "done")];
  },
};

function configFile(path: string, text: string): SourceFile {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: true },
  });
  return project.createSourceFile(path, text);
}

function solidImportName(file: SourceFile): string | undefined {
  return file
    .getImportDeclaration((d) => d.getModuleSpecifierValue() === SOLID_1_PLUGIN)
    ?.getDefaultImport()
    ?.getText();
}

function moveSolidPlugin(file: SourceFile, options: string): void {
  const local = solidImportName(file);
  file
    .getImportDeclaration((d) => d.getModuleSpecifierValue() === SOLID_1_PLUGIN)
    ?.setModuleSpecifier(SOLID_2_PLUGIN);
  if (!local) return;
  const calls = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText() === local && !call.getArguments().length);
  for (const call of calls) call.addArgument(options);
}

function dropWidgetsPlugin(file: SourceFile): void {
  const calls: CallExpression[] = file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => call.getExpression().getText() === "glasshomeWidgets");
  for (const call of calls.reverse()) {
    const parent = call.getParent();
    const element = Node.isSpreadElement(parent) ? parent : call;
    const list = element.getParent();
    if (Node.isArrayLiteralExpression(list)) list.removeElement(element);
  }
  const decl = file
    .getImportDeclarations()
    .find((d) => d.getNamedImports().some((named) => named.getName() === "glasshomeWidgets"));
  if (!decl) return;
  if (decl.getNamedImports().length === 1 && !decl.getDefaultImport()) {
    const text = file.getFullText();
    const end = text[decl.getEnd()] === "\n" ? decl.getEnd() + 1 : decl.getEnd();
    file.replaceWithText(text.slice(0, decl.getStart()) + text.slice(end));
  } else {
    decl
      .getNamedImports()
      .find((named) => named.getName() === "glasshomeWidgets")
      ?.remove();
  }
}

function configPaths(stem: string, ctx: RuleContext): string[] {
  return CONFIG_EXTENSIONS.map((ext) => `${stem}.config.${ext}`).filter(
    (p) => ctx.read(p) !== null,
  );
}

const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies"];

function declarePlugin(ctx: RuleContext): void {
  const text = ctx.read("package.json");
  if (text === null) return;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return;
  }
  if (!isRecord(data)) return;
  const has = DEPENDENCY_SECTIONS.some((section) => {
    const entries = data[section];
    return isRecord(entries) && SOLID_2_PLUGIN in entries;
  });
  if (has) return;
  const dev = isRecord(data.devDependencies) ? data.devDependencies : {};
  data.devDependencies = { ...dev, [SOLID_2_PLUGIN]: cli.dependencies[SOLID_2_PLUGIN] };
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0];
  const next = `${JSON.stringify(data, null, indent)}${text.endsWith("\n") ? "\n" : ""}`;
  ctx.write("package.json", next);
}

function editConfig(
  rule: RuleId,
  ctx: RuleContext,
  stem: string,
  change: (file: SourceFile, path: string) => RuleHit["status"] | null,
): RuleHit[] {
  const hits = configPaths(stem, ctx).flatMap((path) => {
    const file = configFile(path, ctx.read(path) ?? "");
    const status = change(file, path);
    if (!status) return [];
    ctx.write(path, file.getFullText());
    return [plainHit(rule, path, lineOf(file.getFullText(), SOLID_2_PLUGIN), status)];
  });
  if (hits.length) declarePlugin(ctx);
  return hits;
}

export const viteRule: RuleImpl = {
  project(_root, ctx) {
    const templates = configPaths("vite", ctx).filter(
      (p) => squash(ctx.read(p) ?? "") === squash(TEMPLATE_VITE),
    );
    for (const path of templates) ctx.write(path, null);
    const removed = templates.map((path) => plainHit("P-vite", path, 1, "done"));
    const edited = editConfig("P-vite", ctx, "vite", (file, path) => {
      if (templates.includes(path)) return null;
      const mentioned =
        solidImportName(file) !== undefined || file.getFullText().includes("glasshomeWidgets");
      if (!mentioned) return null;
      dropWidgetsPlugin(file);
      moveSolidPlugin(file, "{ dev: false, refresh: false }");
      return "check";
    });
    return [...removed, ...edited];
  },
};

function widenDedupe(file: SourceFile): void {
  const lists = file
    .getDescendantsOfKind(SyntaxKind.PropertyAssignment)
    .filter((prop) => prop.getName() === "dedupe")
    .map((prop) => prop.getInitializer())
    .filter(Node.isArrayLiteralExpression);
  for (const list of lists) {
    const has = list.getElements().map((e) => (Node.isStringLiteral(e) ? e.getLiteralValue() : ""));
    for (const name of VITEST_DEDUPE)
      if (!has.includes(name)) list.addElement(JSON.stringify(name));
  }
}

export const vitestRule: RuleImpl = {
  project(_root, ctx) {
    return editConfig("P-vitest", ctx, "vitest", (file) => {
      if (solidImportName(file) === undefined) return null;
      moveSolidPlugin(file, "{ dev: true, refresh: false }");
      widenDedupe(file);
      return "done";
    });
  },
};
