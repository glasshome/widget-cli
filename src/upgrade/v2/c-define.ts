import type { WeatherForecast } from "@glasshome/widget-sdk";
import { dirname } from "node:path";
import {
  type CallExpression,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
  type TypeAliasDeclaration,
} from "ts-morph";
import { isTestFile } from "./ast";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, importedCalls, SDK } from "./sdk-kit";
import { defineWidgetObjects, lineRange, manifestObjects, removeProperty } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { indentOf, localNames } from "./solid-kit";
import { unwrapParens } from "./widget-kit";

const FORECAST_KEYS = {
  datetime: true,
  temperature: true,
  temp_low: true,
  temp_high: true,
  humidity: true,
  wind_bearing: true,
  wind_speed: true,
  precipitation: true,
  precipitation_probability: true,
  condition: true,
  pressure: true,
  cloud_coverage: true,
  uv_index: true,
} as const satisfies Record<keyof WeatherForecast, true>;

const NOT_FORECAST = (name: string) =>
  `WeatherForecast holds its thirteen keys only; ${name} is not one.`;
const TIMELINE = "useHistory returns timeline.";
const STATISTIC_ID = "useHistory takes an entity id; a statistic id with : is refused.";
const WATCH_ERROR =
  "A watch error carries a kind, refused or failed, and no message. Read error.kind and word each kind yourself.";
const WATCH_HOOKS = [
  "useEntityHistory",
  "useEntityStatistics",
  "useHistory",
  "useCalendarEvents",
  "useForecast",
  "useForecasts",
] as const;

const typeName = (node: Node): string => {
  const type = node.getType().getNonNullableType();
  const own = type.getAliasSymbol() ?? type.getSymbol();
  const element = type.getArrayElementType();
  return own?.getName() ?? element?.getSymbol()?.getName() ?? "";
};

function targetLiteral(call: Node): Node | undefined {
  if (!Node.isCallExpression(call)) return undefined;
  const [target] = call.getArguments();
  const body = target && Node.isArrowFunction(target) ? unwrapParens(target.getBody()) : target;
  return body && (Node.isStringLiteral(body) || Node.isNoSubstitutionTemplateLiteral(body))
    ? body
    : undefined;
}

function shapeHeld(file: SourceFile, plan: Plan): void {
  for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    const name = access.getName();
    if (name === "entityHistory") {
      plan.held.push({ start: access.getNameNode().getStart(), status: "fix", message: TIMELINE });
    } else if (!(name in FORECAST_KEYS) && typeName(access.getExpression()) === "WeatherForecast") {
      plan.held.push({
        start: access.getNameNode().getStart(),
        status: "fix",
        message: NOT_FORECAST(name),
      });
    }
  }
}

function watchErrorHeld(file: SourceFile, plan: Plan): void {
  const watched = WATCH_HOOKS.some((hook) => localNames(file, DATA_MODULES, hook).length > 0);
  if (!watched) return;
  for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    const owner = access.getExpression();
    if (
      access.getName() === "message" &&
      Node.isPropertyAccessExpression(owner) &&
      owner.getName() === "error"
    ) {
      plan.held.push({
        start: access.getNameNode().getStart(),
        status: "fix",
        message: WATCH_ERROR,
      });
    }
  }
}

function statisticHeld(file: SourceFile, plan: Plan): void {
  for (const hook of ["useEntityStatistics", "useEntityHistory"]) {
    for (const call of importedCalls(file, DATA_MODULES, hook)) {
      const literal = targetLiteral(call);
      const text = literal && Node.isStringLiteral(literal) ? literal.getLiteralText() : "";
      if (text.includes(":")) {
        plan.held.push({ start: call.getStart(), status: "fix", message: STATISTIC_ID });
      }
    }
  }
}

export const watchShapes: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-watch-shapes", () => {
      const plan: Plan = { edits: [], held: [] };
      shapeHeld(file, plan);
      watchErrorHeld(file, plan);
      statisticHeld(file, plan);
      return plan;
    });
  },
};

function settingsName(file: Node): string | undefined {
  for (const object of file.getDescendantsOfKind(SyntaxKind.ObjectLiteralExpression)) {
    const call = object.getParent();
    if (!Node.isCallExpression(call) || call.getExpression().getText() !== "defineWidget") continue;
    const prop = object.getProperty("settings");
    if (Node.isShorthandPropertyAssignment(prop)) return prop.getName();
    const init = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
    if (init && Node.isIdentifier(init)) return init.getText();
  }
  return undefined;
}

/** The edit for one reference to a config alias, or undefined when the reference stays as it is. */
function propsReference(
  ref: Node,
  file: SourceFile,
  settings: string,
  calls: readonly CallExpression[],
): Edit | undefined {
  const holder = ref.getParent();
  if (ref.getSourceFile() !== file || !Node.isTypeReference(holder)) return undefined;
  const member = holder.getParent();
  const literal = member?.getParent();
  const param = literal?.getParent();
  if (
    Node.isPropertySignature(member) &&
    member.getName() === "config" &&
    Node.isTypeLiteral(literal) &&
    literal.getMembers().length === 1 &&
    Node.isParameterDeclaration(param)
  ) {
    return {
      start: literal.getStart(),
      end: literal.getEnd(),
      text: `WidgetProps<typeof ${settings}>`,
      status: "done",
    };
  }
  const call = calls.find(
    (c) => c.getTypeArguments().length === 1 && c.getTypeArguments()[0] === holder,
  );
  return call
    ? { start: holder.getStart() - 1, end: holder.getEnd() + 1, text: "", status: "done" }
    : undefined;
}

function aliasPlan(
  alias: TypeAliasDeclaration,
  file: SourceFile,
  settings: string,
  calls: readonly CallExpression[],
): { edits: Edit[]; others: number } {
  const edits: Edit[] = [];
  let others = 0;
  for (const ref of alias.getNameNode().findReferencesAsNodes()) {
    if (ref === alias.getNameNode()) continue;
    const edit = propsReference(ref, file, settings, calls);
    if (edit) edits.push(edit);
    else others += 1;
  }
  return { edits, others };
}

export const widgetProps: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-widget-props", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const settings = settingsName(file);
      const calls = importedCalls(file, [SDK], "defineWidget");
      if (!settings) return plan;
      for (const alias of file.getTypeAliases()) {
        const type = alias.getTypeNode()?.getText().replace(/\s+/g, " ");
        if (type !== `Infer<typeof ${settings}>`) continue;
        const { edits, others } = aliasPlan(alias, file, settings, calls);
        if (!edits.length) continue;
        imports.local("WidgetProps", [SDK], SDK, true);
        if (others === 0 && !alias.isExported()) {
          const { start, end } = lineRange(alias);
          edits.push({ start, end, text: "" });
          imports.prune([SDK], "Infer");
        }
        plan.edits.push(...edits);
      }
      return plan;
    });
  },
};

const STEPS =
  'migrate takes keyed steps: migrate: { 2: (config) => ({ ...config, units: "c" }) }. The highest key is the config version.';

const STEPS_UNREAD =
  "The upgrade cannot read configVersion here. Write migrate steps keyed up to its number: migrate: { 2: (config) => config }.";

function migrateFunction(object: ObjectLiteralExpression): Node | undefined {
  const prop = object.getProperty("migrate");
  if (!prop) return undefined;
  if (Node.isMethodDeclaration(prop)) return prop;
  if (!Node.isPropertyAssignment(prop)) return undefined;
  const init = prop.getInitializer();
  return init && !Node.isObjectLiteralExpression(init) && !namesSteps(init) ? prop : undefined;
}

function namesSteps(node: Node): boolean {
  if (!Node.isIdentifier(node)) return false;
  return node.getDefinitionNodes().some((decl) => {
    const init = Node.isVariableDeclaration(decl) ? decl.getInitializer() : undefined;
    return init !== undefined && Node.isObjectLiteralExpression(init);
  });
}

function addedStep(
  object: ObjectLiteralExpression,
  manifest: ObjectLiteralExpression | undefined,
  n: number,
): Edit {
  const props = object.getProperties();
  const at = props.findIndex((p) => p === manifest?.getParent());
  const after = props[at + 1];
  const step = `migrate: { ${n}: (config) => config },`;
  if (after) {
    return {
      start: after.getStart(),
      end: after.getStart(),
      text: `${step}\n${indentOf(after)}`,
      status: "done",
    };
  }
  const end = props[at]?.getEnd() ?? object.getEnd() - 1;
  return { start: end, end, text: `, ${step.replace(/,$/, "")}`, status: "done" };
}

function versionNumber(manifest: ObjectLiteralExpression | undefined): number | undefined {
  const version = manifest?.getProperty("configVersion");
  const literal = Node.isPropertyAssignment(version) ? version.getInitializer() : undefined;
  return literal && Node.isNumericLiteral(literal) ? literal.getLiteralValue() : undefined;
}

function stepsPlan(object: ObjectLiteralExpression, file: SourceFile, plan: Plan): void {
  const manifest = manifestObjects(file).find((m) => m.getParent()?.getParent() === object);
  const version = manifest?.getProperty("configVersion");
  const n = versionNumber(manifest);
  if (version && manifest && n !== undefined) {
    const { start, end } = removeProperty(manifest, version);
    plan.edits.push({ start, end, text: "", status: "done" });
  } else if (version) {
    plan.held.push({ start: version.getStart(), status: "fix", message: STEPS_UNREAD });
  }
  const declared = object.getProperty("manifest");
  if (declared && !manifest) {
    plan.held.push({ start: declared.getStart(), status: "fix", message: STEPS_UNREAD });
  }
  if (n !== undefined && n > 1 && !object.getProperty("migrate")) {
    plan.edits.push(addedStep(object, manifest, n));
  }
}

export const migrateSteps: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-migrate-steps", () => {
      const plan: Plan = { edits: [], held: [] };
      const rel = file.getFilePath().slice(ctx.root.length + 1);
      const marker = `${dirname(rel)}/.schema-hash`;
      for (const object of defineWidgetObjects(file)) {
        const fn = migrateFunction(object);
        stepsPlan(object, file, plan);
        if (fn) plan.held.push({ start: fn.getStart(), status: "fix", message: STEPS });
        if (ctx.read(marker) !== null) ctx.write(marker, null);
      }
      return plan;
    });
  },
};

const DEFINITION_FIELDS = new Set([
  "validate",
  "defaultConfig",
  "schema",
  "configVersion",
  "manifest",
  "component",
  "migrate",
  "check",
  "messages",
]);
const TESTING = "@glasshome/widget-sdk/testing";
const SEALED =
  "Authors do not read definitions. A test that needs one imports readDefinition from @glasshome/widget-sdk/testing.";
const SEALED_IN_WIDGET = "A widget does not read its own definition. Delete the read.";

function isDefineCall(node: Node): boolean {
  const call = unwrapParens(node);
  if (!Node.isCallExpression(call)) return false;
  const callee = call.getExpression();
  const defines = localNames(call.getSourceFile(), [SDK], "defineWidget");
  return Node.isIdentifier(callee) && defines.includes(callee.getText());
}

function exportsDefinition(file: SourceFile | undefined): boolean {
  return (file?.getExportAssignments() ?? []).some(
    (exported) => !exported.isExportEquals() && isDefinition(exported.getExpression()),
  );
}

function isDefinition(node: Node): boolean {
  if (isDefineCall(node)) return true;
  if (!Node.isIdentifier(node)) return false;
  return (node.getSymbol()?.getDeclarations() ?? []).some((decl) => {
    if (Node.isVariableDeclaration(decl)) {
      const init = decl.getInitializer();
      return init !== undefined && isDefineCall(init);
    }
    if (!Node.isImportClause(decl) || decl.getDefaultImport() === undefined) return false;
    const from = decl.getParent();
    return Node.isImportDeclaration(from) && exportsDefinition(from.getModuleSpecifierSourceFile());
  });
}

function definitionReads(file: SourceFile): Node[] {
  const reads: Node[] = [];
  for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (DEFINITION_FIELDS.has(access.getName()) && isDefinition(access.getExpression())) {
      reads.push(access.getExpression());
    }
  }
  for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const pattern = decl.getNameNode();
    const init = decl.getInitializer();
    if (!Node.isObjectBindingPattern(pattern) || !init || !isDefinition(init)) continue;
    const named = pattern
      .getElements()
      .some((el) => DEFINITION_FIELDS.has(el.getPropertyNameNode()?.getText() ?? el.getName()));
    if (named) reads.push(init);
  }
  return reads;
}

export const definitionReadsRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-definition-reads", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const reads = definitionReads(file);
      if (!reads.length) return plan;
      const inTest = isTestFile(ctx, file);
      const reader = inTest ? imports.local("readDefinition", [TESTING], TESTING) : undefined;
      for (const read of reads) {
        if (!reader) {
          const message = inTest ? SEALED : SEALED_IN_WIDGET;
          plan.held.push({ start: read.getStart(), status: "fix", message });
          continue;
        }
        plan.edits.push({
          start: read.getStart(),
          end: read.getEnd(),
          text: `${reader}(${read.getText()})`,
          status: "check",
          message: SEALED,
        });
      }
      return plan;
    });
  },
};
