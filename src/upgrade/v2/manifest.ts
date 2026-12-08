import { widgetManifestSchema } from "@glasshome/widget-contract";
import semver from "semver";
import { Node, type ObjectLiteralExpression, type SourceFile, SyntaxKind } from "ts-morph";
import { planAgentStubs } from "../../utils/agent-guide";
import { siteHit } from "./ast";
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

function manifestLiteral(entries: readonly [string, unknown][]): string {
  return `{ ${entries.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(", ")} }`;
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

function sameValue(initializer: Node | undefined, value: unknown): boolean {
  if (Node.isStringLiteral(initializer) || Node.isNoSubstitutionTemplateLiteral(initializer)) {
    return initializer.getLiteralText() === value;
  }
  return initializer?.getText() === JSON.stringify(value);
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

function mergeInto(
  ctx: RuleContext,
  file: SourceFile,
  object: ObjectLiteralExpression,
  entries: readonly [string, unknown][],
): RuleHit[] {
  const conflicts: RuleHit[] = [];
  for (const [key, value] of entries) {
    const existing = object.getProperty(key);
    if (!existing) {
      object.addPropertyAssignment({ name: key, initializer: JSON.stringify(value) });
    } else if (
      Node.isPropertyAssignment(existing) &&
      !sameValue(existing.getInitializer(), value)
    ) {
      const said = `${key}: manifest.json said ${JSON.stringify(value)}; the TypeScript value stays.`;
      conflicts.push(siteHit(ctx, file, "P-manifest", existing, "check", said));
    }
  }
  return conflicts;
}

export const manifestRule: RuleImpl = {
  source(file, ctx) {
    const widget = /^src\/([^/]+)\/index\.tsx$/.exec(
      file.getFilePath().slice(ctx.root.length + 1),
    )?.[1];
    const data = widget ? readManifest(ctx, widget) : null;
    const args = defineWidgetArgument(file);
    if (!widget || !data || !args) return [];
    const entries = MANIFEST_KEYS.filter((key) => key in data && !AUTHORED_ONLY.has(key)).map(
      (key): [string, unknown] => [key, data[key]],
    );
    const inline = args.getProperty("manifest");
    const target = Node.isPropertyAssignment(inline) ? inline.getInitializer() : undefined;
    if (inline && !Node.isObjectLiteralExpression(target)) return [];
    const conflicts = Node.isObjectLiteralExpression(target)
      ? mergeInto(ctx, file, target, entries)
      : [];
    const added = inline ?? insertManifest(args, manifestLiteral(entries));
    ctx.write(`src/${widget}/manifest.json`, null);
    const notes = [
      floorNote(data),
      typeof data.configVersion === "number" && data.configVersion > 1
        ? `configVersion ${data.configVersion} now comes from the migrate keys: write keyed steps up to ${data.configVersion} (C-migrate-steps).`
        : undefined,
    ];
    return [
      siteHit(ctx, file, "P-manifest", added, "done"),
      ...conflicts,
      ...notes.flatMap((note) =>
        note ? [siteHit(ctx, file, "P-manifest", added, "check", note)] : [],
      ),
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
