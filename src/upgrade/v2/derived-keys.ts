import { Node, SyntaxKind, type SourceFile } from "ts-morph";
import { exampleIdItems } from "../../build/checks";
import { mergeCatalogs, type SharedCatalog } from "../../build/merge-catalogs";
import { packageName, scopeOf } from "../../cli/project";
import { literalOf, isLiteral, settingsDomains, widgetFolder } from "./derived-kit";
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

const isTCall = (call: Node): boolean => {
  if (!Node.isCallExpression(call)) return false;
  const callee = call.getExpression();
  return (
    callee.getText() === "t" ||
    (Node.isPropertyAccessExpression(callee) && callee.getName() === "t")
  );
};

function literalsOf(file: SourceFile, text: string): Node[] {
  return file
    .getDescendantsOfKind(SyntaxKind.StringLiteral)
    .filter((lit) => lit.getLiteralText() === text);
}

interface KeyPlan {
  rename: Map<string, string>;
  pinned: Set<string>;
  all: Set<string>;
}

const plans = new WeakMap<RuleContext, Map<string, KeyPlan>>();

function planFor(file: SourceFile, ctx: RuleContext, widget: string): KeyPlan | undefined {
  const cached = plans.get(ctx) ?? new Map<string, KeyPlan>();
  plans.set(ctx, cached);
  const known = cached.get(widget);
  if (known) return known;
  const own = readJson(ctx, `src/${widget}/locales/en.json`);
  if (!own) return undefined;
  const prefix = `${widget}.`;
  const pinned = new Set<string>();
  const wanted = Object.keys(own).filter(
    (key) => key.startsWith(prefix) && key.length > prefix.length,
  );
  const sources = file
    .getProject()
    .getSourceFiles()
    .filter((source) => /\.tsx?$/.test(source.getFilePath()) && !source.isDeclarationFile());
  for (const key of wanted) {
    for (const source of sources) {
      const inside = source.getFilePath().startsWith(`${ctx.root}/src/${widget}/`);
      for (const lit of literalsOf(source, key)) {
        const call = lit.getParent();
        if (
          !(
            inside &&
            Node.isCallExpression(call) &&
            isTCall(call) &&
            call.getArguments()[0] === lit
          )
        ) {
          pinned.add(key);
        }
      }
    }
  }
  const locales = localesOf(ctx, widget).map((path) => ({
    path,
    catalog: readJson(ctx, path) ?? {},
  }));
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
  const made = { rename, pinned, all: new Set(wanted) };
  cached.set(widget, made);
  return made;
}

export const bareKeys: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-bare-keys", () => {
      const plan: Plan = { edits: [], held: [] };
      const rel = file
        .getFilePath()
        .slice(ctx.root.length + 1)
        .split("/");
      const widget = rel[0] === "src" ? rel[1] : undefined;
      if (!widget || !ctx.widgets.includes(widget) || !/\.tsx?$/.test(file.getFilePath()))
        return plan;
      const keys = planFor(file, ctx, widget);
      if (!keys) return plan;
      const prefix = `${widget}.`;
      for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const [key] = call.getArguments();
        if (!key || !isTCall(call)) continue;
        if (Node.isStringLiteral(key)) {
          const text = key.getLiteralText();
          const bare = keys.rename.get(text);
          if (bare !== undefined) {
            plan.edits.push({
              start: key.getStart(),
              end: key.getEnd(),
              text: `${key.getText().slice(0, 1)}${bare}${key.getText().slice(0, 1)}`,
              status: "done",
            });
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
        `Publishing reads the scope from the package name. Name the package @<scope>/${name}, or pass --scope <scope> at publish.`,
      ),
    ];
  },
};
