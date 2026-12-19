import { widgetManifestSchema } from "@glasshome/widget-contract";
import semver from "semver";
import { Node, type ObjectLiteralExpression, type SourceFile, SyntaxKind } from "ts-morph";
import { planAgentStubs } from "../../utils/agent-guide";
import { siteHit } from "./ast";
import { literalOf, sameValue } from "./derived-kit";
import type { RuleContext, RuleHit, RuleImpl } from "./engine";
import { isRecord, plainHit } from "./project";

const MANIFEST_KEYS = Object.keys(widgetManifestSchema.shape);
const AUTHORED_ONLY = new Set([
  "version",
  "sdkVersion",
  "schema",
  "defaultConfig",
  "cssUrl",
  "configVersion",
]);
const SDK_2_FLOOR = "2.0.0";

function defineWidgetArgument(file: SourceFile): ObjectLiteralExpression | undefined {
  const exported = file.getExportAssignment((e) => !e.isExportEquals())?.getExpression();
  if (!Node.isCallExpression(exported) || exported.getExpression().getText() !== "defineWidget") {
    return undefined;
  }
  const arg = exported.getArguments()[0];
  return Node.isObjectLiteralExpression(arg) ? arg : undefined;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function tsLiteral(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(tsLiteral).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).map(
      ([key, item]) => `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${tsLiteral(item)}`,
    );
    return entries.length ? `{ ${entries.join(", ")} }` : "{}";
  }
  return JSON.stringify(value);
}

function manifestLiteral(entries: readonly [string, unknown][]): string {
  return tsLiteral(Object.fromEntries(entries));
}

function insertManifest(args: ObjectLiteralExpression, literal: string) {
  const text = args.getText();
  if (!text.includes("\n")) {
    const rest = text.slice(1, -1).trim();
    const replaced = args.replaceWithText(`{ manifest: ${literal}${rest ? `, ${rest}` : ""} }`);
    return replaced
      .asKindOrThrow(SyntaxKind.ObjectLiteralExpression)
      .getPropertyOrThrow("manifest");
  }
  return args.insertPropertyAssignment(0, { name: "manifest", initializer: literal });
}

function readManifest(ctx: RuleContext, widget: string): Record<string, unknown> | null {
  const text = ctx.read(`src/${widget}/manifest.json`);
  if (text === null) return null;
  try {
    const data: unknown = JSON.parse(text);
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

function floorNote(data: Record<string, unknown>): string | undefined {
  const range = data.sdkVersion;
  const floor =
    typeof range === "string" && semver.validRange(range) ? semver.minVersion(range) : null;
  return floor && semver.gt(floor, SDK_2_FLOOR)
    ? `SDK ${floor.version} floor: pass --min-sdk ${floor.version} at publish.`
    : undefined;
}

const unmergedNote = (key: string) =>
  `${key} in manifest.json is not merged: write it into manifest by hand.`;

function hasOpaqueMember(object: ObjectLiteralExpression): boolean {
  return object
    .getProperties()
    .some(
      (prop) =>
        Node.isSpreadAssignment(prop) ||
        ((Node.isPropertyAssignment(prop) || Node.isMethodDeclaration(prop)) &&
          Node.isComputedPropertyName(prop.getNameNode())),
    );
}

interface Merge {
  conflicts: RuleHit[];
  unmerged: { key: string; at?: Node }[];
}

function mergeInto(
  ctx: RuleContext,
  file: SourceFile,
  object: ObjectLiteralExpression,
  entries: readonly [string, unknown][],
): Merge {
  const merge: Merge = { conflicts: [], unmerged: [] };
  const opaque = hasOpaqueMember(object);
  for (const [key, value] of entries) {
    const existing = object.getProperty(key);
    if (!existing && opaque) merge.unmerged.push({ key });
    else if (!existing) object.addPropertyAssignment({ name: key, initializer: tsLiteral(value) });
    else if (!Node.isPropertyAssignment(existing)) merge.unmerged.push({ key, at: existing });
    else if (!sameValue(literalOf(existing.getInitializer()), value)) {
      const said = `${key}: manifest.json said ${JSON.stringify(value)}; the TypeScript value stays.`;
      merge.conflicts.push(siteHit(ctx, file, "P-manifest", existing, "check", said));
    }
  }
  return merge;
}

function configVersionEntry(data: Record<string, unknown>): [string, unknown][] {
  const version = data.configVersion;
  return typeof version === "number" && version > 1 ? [["configVersion", version]] : [];
}

export const manifestRule: RuleImpl = {
  source(file, ctx) {
    const widget = /^src\/([^/]+)\/index\.tsx$/.exec(
      file.getFilePath().slice(ctx.root.length + 1),
    )?.[1];
    const data = widget ? readManifest(ctx, widget) : null;
    const args = defineWidgetArgument(file);
    if (!widget || !data || !args) return [];
    const entries = [
      ...MANIFEST_KEYS.filter((key) => key in data && !AUTHORED_ONLY.has(key)).map(
        (key): [string, unknown] => [key, data[key]],
      ),
      ...configVersionEntry(data),
    ];
    const outside = Object.keys(data).filter(
      (key) => !MANIFEST_KEYS.includes(key) && !AUTHORED_ONLY.has(key),
    );
    const inline = args.getProperty("manifest");
    const target = Node.isPropertyAssignment(inline) ? inline.getInitializer() : undefined;
    const merge: Merge = Node.isObjectLiteralExpression(target)
      ? mergeInto(ctx, file, target, entries)
      : { conflicts: [], unmerged: inline ? entries.map(([key]) => ({ key })) : [] };
    const added = inline ?? insertManifest(args, manifestLiteral(entries));
    const unmerged: Merge["unmerged"] = [...merge.unmerged, ...outside.map((key) => ({ key }))];
    const unmergedHits = unmerged.map(({ key, at }) =>
      siteHit(ctx, file, "P-manifest", at ?? added, "fix", unmergedNote(key)),
    );
    if (unmerged.length) return [...merge.conflicts, ...unmergedHits];
    ctx.write(`src/${widget}/manifest.json`, null);
    const floor = floorNote(data);
    return [
      siteHit(ctx, file, "P-manifest", added, "done"),
      ...merge.conflicts,
      ...(floor ? [siteHit(ctx, file, "P-manifest", added, "check", floor)] : []),
    ];
  },
};

export const agentsRule: RuleImpl = {
  project(_root, ctx) {
    return Object.values(planAgentStubs((path) => ctx.read(path)))
      .filter(({ result }) => result !== "kept")
      .map(({ path, text }) => {
        ctx.write(path, text);
        return plainHit("P-agents", path, 1, "done");
      });
  },
};
