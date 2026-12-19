import { Node, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { deriveCapabilities } from "../../build/derive-capabilities";
import { type AuthorManifest, deriveManifest, titleCase } from "../../build/derive-manifest";
import {
  type Authored,
  authoredGrants,
  defaultConfigOf,
  type Grant,
  isLiteral,
  literalOf,
  readCode,
  sameValue,
  settingsDomains,
  widgetFolder,
} from "./derived-kit";
import type { RuleContext, RuleImpl } from "./engine";
import { defineWidgetObjects, lineRange, manifestObjects, removeProperty } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";

function consent(grants: readonly Grant[], items: number): string {
  const wide = (g: Grant) => g.services === undefined && g.entities === undefined;
  const kept = grants.filter(
    (g) =>
      !(
        g.access === "read" &&
        wide(g) &&
        grants.some((c) => c.domain === g.domain && c.access === "control" && wide(c))
      ),
  );
  const key = (g: Grant) =>
    JSON.stringify([g.domain, g.access, g.services ?? null, g.entities ?? null]);
  return JSON.stringify([kept.map(key).sort(), items]);
}

function droppable(
  file: SourceFile,
  authored: Authored,
  folder: string,
  ctx: Parameters<typeof readCode>[1],
): Set<number> {
  const domains = settingsDomains(file);
  if (!domains) return new Set();
  const schema = { properties: domains };
  const code = readCode(file, ctx, folder);
  const run = (held: readonly Grant[]) =>
    deriveCapabilities({
      schema,
      calls: code.calls,
      reads: code.reads,
      queried: code.queried,
      hass: code.hass,
      sheet: code.sheet,
      widgetFile: `src/${folder}/index.tsx`,
      authored: held,
    });
  const base = run(authored.grants);
  if (base.items.length > 0) return new Set();
  const want = consent(base.capabilities, 0);
  const gone = new Set<number>();
  authored.grants.forEach((grant, index) => {
    if (grant.services !== undefined || grant.entities !== undefined) return;
    const trial = authored.grants.filter((_, i) => i !== index && !gone.has(i));
    const out = run(trial);
    if (out.items.length === 0 && consent(out.capabilities, 0) === want) gone.add(index);
  });
  return gone;
}

export const derivedGrants: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-derived-grants", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const authored = authoredGrants(file);
      if (!folder || !authored) return plan;
      const gone = droppable(file, authored, folder, ctx);
      if (!gone.size) return plan;
      const prop = authored.object.getProperty("capabilities");
      if (gone.size === authored.grants.length && prop) {
        const { start, end } = removeProperty(authored.object, prop);
        plan.edits.push({ start, end, text: "", status: "done" });
        return plan;
      }
      const els = authored.elements;
      const lastKept =
        els
          .map((_, i) => i)
          .filter((i) => !gone.has(i))
          .at(-1) ?? -1;
      els.forEach((el, i) => {
        if (!gone.has(i) || i > lastKept) return;
        const next = els[i + 1];
        if (next)
          plan.edits.push({ start: el.getStart(), end: next.getStart(), text: "", status: "done" });
      });
      const tail = els.slice(lastKept + 1);
      const kept = els[lastKept];
      const last = tail.at(-1);
      if (kept && last) {
        plan.edits.push({ start: kept.getEnd(), end: last.getEnd(), text: "", status: "done" });
      }
      return plan;
    });
  },
};

const NAME_HINT = (word: string) =>
  `The name now reads ${titleCase(word)}, from the folder. Write name: "${capitalised(word)}" to keep the old one.`;

const capitalised = (folder: string): string =>
  folder
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

export const nameFolder: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-name-folder", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const [object] = manifestObjects(file);
      const prop = object?.getProperty("name");
      const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
      if (!folder || !object || !prop || !init || !Node.isStringLiteral(init)) return plan;
      const name = init.getLiteralText();
      const built = titleCase(folder);
      const old = capitalised(folder);
      if (name !== built && name !== old) return plan;
      const { start, end } = removeProperty(object, prop);
      plan.edits.push(
        name === built
          ? { start, end, text: "", status: "done" }
          : { start, end, text: "", status: "check", message: NAME_HINT(folder) },
      );
      return plan;
    });
  },
};

function importedJson(file: SourceFile, name: string): Node | undefined {
  return file
    .getImportDeclarations()
    .find(
      (d) =>
        d.getDefaultImport()?.getText() === name &&
        d.getModuleSpecifierValue() === "./locales/en.json",
    );
}

function testedFromOutside(file: SourceFile, folder: string, ctx: RuleContext): boolean {
  const prefix = `${ctx.root}/src/${folder}/`;
  return file
    .getProject()
    .getSourceFiles()
    .some(
      (other) =>
        other !== file &&
        other.getFilePath().startsWith(prefix) &&
        /\.test\.tsx?$/.test(other.getFilePath()) &&
        other.getImportDeclarations().some((d) => d.getModuleSpecifierSourceFile() === file),
    );
}

export const messagesRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-messages", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const [define] = defineWidgetObjects(file);
      const prop = define?.getProperty("messages");
      const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
      const decl = init && Node.isIdentifier(init) ? importedJson(file, init.getText()) : undefined;
      if (!folder || !define || !prop || !decl) return plan;
      if (ctx.read(`src/${folder}/locales/en.json`) === null) return plan;
      if (testedFromOutside(file, folder, ctx)) return plan;
      const { start, end } = removeProperty(define, prop);
      const line = lineRange(decl);
      plan.edits.push({ start, end, text: "", status: "done" }, { ...line, text: "" });
      return plan;
    });
  },
};

const SIZE_KEYS = ["name", "minSize", "maxSize", "defaultSize", "examples"] as const;

function authoredOf(object: ObjectLiteralExpression): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const key of SIZE_KEYS) {
    const prop = object.getProperty(key);
    if (!prop) continue;
    const value = Node.isPropertyAssignment(prop) ? literalOf(prop.getInitializer()) : undefined;
    if (!isLiteral(value) || value === undefined) return undefined;
    out[key] = value;
  }
  return out;
}

function deriveFrom(
  folder: string,
  authored: Record<string, unknown>,
  config: Record<string, unknown>,
) {
  return deriveManifest({
    folder,
    authored: authored as unknown as AuthorManifest,
    defaultConfig: config,
  });
}

export const defaultSize: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-default-size", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const [object] = manifestObjects(file);
      const prop = object?.getProperty("defaultSize");
      if (!folder || !object || !prop) return plan;
      const authored = authoredOf(object);
      if (!authored || !authored.defaultSize || !authored.minSize) return plan;
      const { defaultSize: held, ...rest } = authored;
      if (!sameValue(deriveFrom(folder, rest, {}).defaultSize, held)) return plan;
      const { start, end } = removeProperty(object, prop);
      plan.edits.push({ start, end, text: "", status: "done" });
      return plan;
    });
  },
};

const LABEL_NOTE = "The example now carries the widget name as its label.";

export const derivedExample: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-derived-example", () => {
      const plan: Plan = { edits: [], held: [] };
      const folder = widgetFolder(file, ctx);
      const [object] = manifestObjects(file);
      const prop = object?.getProperty("examples");
      const config = defaultConfigOf(file);
      if (!folder || !object || !prop || !config) return plan;
      const authored = authoredOf(object);
      if (!authored || !authored.minSize || !Array.isArray(authored.examples)) return plan;
      const { examples, ...rest } = authored;
      const derived = deriveFrom(folder, rest, config).examples;
      const [held] = examples as { label?: string; size?: unknown; config?: unknown }[];
      const [made] = derived;
      if (examples.length !== 1 || !held || !made) return plan;
      const same =
        sameValue(held.size, made.size) &&
        sameValue(held.config, made.config) &&
        (held.label === undefined || held.label === made.label);
      if (!same) return plan;
      const { start, end } = removeProperty(object, prop);
      plan.edits.push(
        held.label === undefined
          ? { start, end, text: "", status: "check", message: LABEL_NOTE }
          : { start, end, text: "", status: "done" },
      );
      return plan;
    });
  },
};
