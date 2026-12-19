import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { exampleIdItems } from "../../build/checks";
import { mergeCatalogs, type SharedCatalog } from "../../build/merge-catalogs";
import { packageName, scopeOf } from "../../cli/project";
import { literalOf, isLiteral, settingsDomains, widgetFolder } from "./derived-kit";
import { isCatalogLookupArg, isTCall, keyTableOf, onlyTReadsOf } from "./key-tables";
import type { RuleContext, RuleImpl } from "./engine";
import { lineOf, plainHit } from "./project";
import { manifestObjects } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";

type Catalog = Record<string, string>;

const TEMPLATE = "Catalog keys are bare. Drop the {w}. prefix from this key.";
const PINNED = "Catalog keys are bare. Drop the {w}. prefix from this key here and in the catalog.";
const SHARED =
  "A shared key lives bare in the shared folder's locales/en.json; the build merges it in.";
const WAIVE = ".waive";
const SHARED_PREFIXES = ["common.", "energy."];
const TABLE =
  "This table's keys lost the {w}. prefix with the catalog: every read of it goes to t(). Check nothing else reads these strings.";
const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

function readJson(ctx: RuleContext, path: string): Catalog | undefined {
  const text = ctx.read(path);
  if (text === null) return undefined;
  try {
    const data: unknown = JSON.parse(text);
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Catalog)
      : undefined;
  } catch {
    return undefined;
  }
}

function localesOf(ctx: RuleContext, widget: string): string[] {
  const glob = new Bun.Glob(`src/${widget}/locales/*.json`);
  return [...glob.scanSync({ cwd: ctx.root })]
    .filter((path) => /\/[a-z]{2}(?:-[A-Za-z]+)?(?:\.hash|\.pins)?\.json$/.test(path))
    .sort();
}

function sharedCatalogs(ctx: RuleContext): SharedCatalog[] {
  const glob = new Bun.Glob("src/*/locales/en.json");
  return [...glob.scanSync({ cwd: ctx.root })]
    .map((path) => path.split("/")[1] ?? "")
    .filter((folder) => folder && !ctx.widgets.includes(folder))
    .flatMap((folder) => {
      const catalog = readJson(ctx, `src/${folder}/locales/en.json`);
      return catalog ? [{ folder, catalog }] : [];
    });
}

function literalsOf(file: SourceFile, text: string): Node[] {
  return file
    .getDescendantsOfKind(SyntaxKind.StringLiteral)
    .filter((lit) => lit.getLiteralText() === text);
}

function isKeyArgument(lit: Node): boolean {
  const call = lit.getParent();
  return Node.isCallExpression(call) && isTCall(call) && call.getArguments()[0] === lit;
}

function tableRenames(lit: Node): boolean {
  const table = keyTableOf(lit);
  return table !== undefined && onlyTReadsOf(table);
}

function renameAt(lit: Node, bare: string): { start: number; end: number; text: string } {
  const quote = lit.getText().slice(0, 1);
  return { start: lit.getStart(), end: lit.getEnd(), text: `${quote}${bare}${quote}` };
}

function testKeyPlan(file: SourceFile, ctx: RuleContext): Plan {
  const plan: Plan = { edits: [], held: [] };
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const [key] = call.getArguments();
    if (!key || !isTCall(call) || !Node.isStringLiteral(key)) continue;
    const text = key.getLiteralText();
    const widget = ctx.widgets.find((w) => text.startsWith(`${w}.`));
    const bare = widget ? planFor(file, ctx, widget)?.rename.get(text) : undefined;
    if (bare !== undefined) plan.edits.push({ ...renameAt(key, bare), status: "done" });
  }
  for (const lit of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
    const widget = ctx.widgets.find((w) => lit.getLiteralText().startsWith(`${w}.`));
    const bare = widget ? planFor(file, ctx, widget)?.rename.get(lit.getLiteralText()) : undefined;
    if (bare !== undefined && isCatalogLookupArg(lit)) {
      plan.edits.push({ ...renameAt(lit, bare), status: "done" });
    }
  }
  return plan;
}

interface KeyPlan {
  rename: Map<string, string>;
  pinned: Set<string>;
  all: Set<string>;
}

const plans = new WeakMap<RuleContext, Map<string, KeyPlan>>();

/** Whether the literal is a catalog key the upgrade can prove: a t() argument, a catalog lookup argument or a key table. */
function provenKey(lit: Node, inside: boolean, outsideSrc: boolean): boolean {
  if ((inside || outsideSrc) && (isKeyArgument(lit) || isCatalogLookupArg(lit))) return true;
  return inside && tableRenames(lit);
}

/** The wanted keys some literal in the project uses in a way the upgrade cannot prove is a catalog key. */
function pinnedKeys(
  file: SourceFile,
  ctx: RuleContext,
  widget: string,
  wanted: readonly string[],
): Set<string> {
  const pinned = new Set<string>();
  const sources = file
    .getProject()
    .getSourceFiles()
    .filter((source) => /\.tsx?$/.test(source.getFilePath()) && !source.isDeclarationFile());
  for (const key of wanted) {
    for (const source of sources) {
      if (!source.getFullText().includes(key)) continue;
      const path = source.getFilePath();
      const inside = path.startsWith(`${ctx.root}/src/${widget}/`);
      const outsideSrc = !path.startsWith(`${ctx.root}/src/`);
      for (const lit of literalsOf(source, key)) {
        if (!provenKey(lit, inside, outsideSrc)) pinned.add(key);
      }
    }
  }
  return pinned;
}

function renamesFor(
  ctx: RuleContext,
  widget: string,
  own: Catalog,
  wanted: readonly string[],
  pinned: ReadonlySet<string>,
  locales: readonly { catalog: Catalog }[],
): Map<string, string> {
  const prefix = `${widget}.`;
  const rename = new Map<string, string>();
  for (const key of wanted) {
    const bare = key.slice(prefix.length);
    if (pinned.has(key) || locales.some(({ catalog }) => bare in catalog)) continue;
    rename.set(key, bare);
  }
  const trial = Object.fromEntries(Object.entries(own).map(([k, v]) => [rename.get(k) ?? k, v]));
  for (const item of mergeCatalogs(widget, trial, sharedCatalogs(ctx)).items) {
    const clash = [...rename].find(([, bare]) => item.message.startsWith(`${bare} `));
    if (clash) rename.delete(clash[0]);
  }
  return rename;
}

function writeRenamedCatalogs(
  ctx: RuleContext,
  locales: readonly { path: string; catalog: Catalog }[],
  rename: ReadonlyMap<string, string>,
): void {
  for (const { path, catalog } of locales) {
    const mapKey = (k: string): string => {
      const waived = k.endsWith(WAIVE) ? k.slice(0, -WAIVE.length) : undefined;
      const moved = waived === undefined ? undefined : rename.get(waived);
      return rename.get(k) ?? (moved === undefined ? k : `${moved}${WAIVE}`);
    };
    const next = Object.fromEntries(Object.entries(catalog).map(([k, v]) => [mapKey(k), v]));
    if (JSON.stringify(next) !== JSON.stringify(catalog)) {
      ctx.write(path, `${JSON.stringify(next, null, 2)}\n`);
    }
  }
}

function planFor(file: SourceFile, ctx: RuleContext, widget: string): KeyPlan | undefined {
  const cached = plans.get(ctx) ?? new Map<string, KeyPlan>();
  plans.set(ctx, cached);
  const known = cached.get(widget);
  if (known) return known;
  const own = readJson(ctx, `src/${widget}/locales/en.json`);
  if (!own) return undefined;
  const prefix = `${widget}.`;
  const wanted = Object.keys(own).filter(
    (key) => key.startsWith(prefix) && key.length > prefix.length,
  );
  const pinned = pinnedKeys(file, ctx, widget, wanted);
  const locales = localesOf(ctx, widget).map((path) => ({
    path,
    catalog: readJson(ctx, path) ?? {},
  }));
  const rename = renamesFor(ctx, widget, own, wanted, pinned, locales);
  writeRenamedCatalogs(ctx, locales, rename);
  const made = { rename, pinned, all: new Set(wanted) };
  cached.set(widget, made);
  return made;
}

function callKeyEdits(file: SourceFile, keys: KeyPlan, widget: string, plan: Plan): void {
  const prefix = `${widget}.`;
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const [key] = call.getArguments();
    if (!key || !isTCall(call)) continue;
    if (Node.isStringLiteral(key)) {
      const text = key.getLiteralText();
      const bare = keys.rename.get(text);
      if (bare !== undefined) {
        plan.edits.push({ ...renameAt(key, bare), status: "done" });
      } else if (SHARED_PREFIXES.some((p) => text.startsWith(p))) {
        plan.held.push({ start: key.getStart(), status: "fix", message: SHARED });
      }
    } else if (
      Node.isTemplateExpression(key) &&
      key.getHead().getLiteralText().startsWith(prefix)
    ) {
      plan.held.push({
        start: key.getStart(),
        status: "fix",
        message: TEMPLATE.replace("{w}", widget),
      });
    }
  }
}

function tableKeyEdits(file: SourceFile, keys: KeyPlan, widget: string, plan: Plan): void {
  const tables = new Set<Node>();
  for (const lit of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
    const bare = keys.rename.get(lit.getLiteralText());
    const table = bare === undefined || isKeyArgument(lit) ? undefined : keyTableOf(lit);
    if (bare === undefined || !table || !onlyTReadsOf(table)) continue;
    plan.edits.push({ ...renameAt(lit, bare), status: "done" });
    tables.add(table);
  }
  for (const lit of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
    const bare = keys.rename.get(lit.getLiteralText());
    if (bare !== undefined && isCatalogLookupArg(lit)) {
      plan.edits.push({ ...renameAt(lit, bare), status: "done" });
    }
  }
  for (const table of tables) {
    const at = table.getStart();
    const message = TABLE.replace("{w}", widget);
    plan.edits.push({ start: at, end: at, text: "", status: "check", message });
  }
}

function strayKeyHeld(file: SourceFile, keys: KeyPlan, widget: string, plan: Plan): void {
  const prefix = `${widget}.`;
  for (const lit of file.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
    const text = lit.getLiteralText();
    const call = lit.getParent();
    const own = Node.isCallExpression(call) && isTCall(call) && call.getArguments()[0] === lit;
    if (
      !text.startsWith(prefix) ||
      own ||
      keys.rename.has(text) ||
      keys.pinned.has(text) ||
      ENTITY_ID.test(text)
    )
      continue;
    if (!keys.all.has(text)) {
      plan.held.push({
        start: lit.getStart(),
        status: "fix",
        message: TEMPLATE.replace("{w}", widget),
      });
    }
  }
  for (const key of keys.pinned) {
    for (const lit of literalsOf(file, key)) {
      plan.held.push({
        start: lit.getStart(),
        status: "fix",
        message: PINNED.replace("{w}", widget),
      });
    }
  }
}

export const bareKeys: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-bare-keys", () => {
      const plan: Plan = { edits: [], held: [] };
      const rel = file
        .getFilePath()
        .slice(ctx.root.length + 1)
        .split("/");
      if (rel[0] !== "src" && /\.tsx?$/.test(file.getFilePath())) return testKeyPlan(file, ctx);
      const widget = rel[0] === "src" ? rel[1] : undefined;
      if (!widget || !ctx.widgets.includes(widget) || !/\.tsx?$/.test(file.getFilePath()))
        return plan;
      const keys = planFor(file, ctx, widget);
      if (!keys) return plan;
      callKeyEdits(file, keys, widget, plan);
      tableKeyEdits(file, keys, widget, plan);
      strayKeyHeld(file, keys, widget, plan);
      return plan;
    });
  },
};

export const exampleIds: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-example-ids", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const [object] = manifestObjects(file);
      const prop = object?.getProperty("examples");
      const list = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
      const domains = settingsDomains(file);
      const examples = literalOf(list);
      if (!folder || !list || !domains || !isLiteral(examples) || !Array.isArray(examples))
        return plan;
      const items = exampleIdItems(
        folder,
        examples as { label?: string; config?: Record<string, unknown> }[],
        { properties: domains },
      );
      for (const item of items) {
        const id = /names (\S+), which/.exec(item.message)?.[1];
        if (!id) continue;
        const site = list
          .getDescendantsOfKind(SyntaxKind.StringLiteral)
          .find((lit) => lit.getLiteralText() === id);
        plan.held.push({
          start: (site ?? list).getStart(),
          status: "fix",
          message: `${id} is not in the demo home. Pick an id from @glasshome/widget-contract/demo-home, or leave the setting out of the example.`,
        });
      }
      return plan;
    });
  },
};

export const pkgScope: RuleImpl = {
  project(root, ctx) {
    const name = packageName(root);
    if (name === null || scopeOf(name) !== null || ctx.widgets.length === 0) return [];
    const text = ctx.read("package.json") ?? "";
    return [
      plainHit(
        "P-pkg-scope",
        "package.json",
        lineOf(text, '"name"'),
        "fix",
        `Publishing reads the scope from the package name. Name the package @<scope>/${name}, or pass --scope <scope> at publish. Your scope is your Hub username, or the slug of a team you admin.`,
      ),
    ];
  },
};
