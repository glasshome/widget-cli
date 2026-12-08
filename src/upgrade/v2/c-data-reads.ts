import { isKind, KIND_ALIASES } from "@glasshome/widget-contract";
import {
  type ArrayLiteralExpression,
  type CallExpression,
  Node,
  type ObjectLiteralExpression,
  type PropertyAccessExpression,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import {
  DATA_MODULES,
  HASS_DOOR,
  HOME,
  Hoister,
  importedCalls,
  localsOf,
  SDK,
  translation,
  UI_MODULES,
  viewsHoist,
} from "./sdk-kit";
import { lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";

const IMAGE_MODULES: readonly string[] = [SDK, ...UI_MODULES];

const CONFIG_KEYS: Readonly<Record<string, "timeZone" | "units" | "currency" | "country">> = {
  time_zone: "timeZone",
  unit_system: "units",
  currency: "currency",
  country: "country",
};

const LANGUAGE_WHY =
  "This is the language the widget's words use, which a member can set apart from Home Assistant's.";

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

interface ConfigRead {
  text: string;
  message?: string;
}

function configRead(access: PropertyAccessExpression, hoister: Hoister): ConfigRead | undefined {
  const key = access.getName();
  const home = CONFIG_KEYS[key];
  if (home) {
    const bind = hoister.bind(access, HOME);
    return bind === undefined ? undefined : { text: `${bind}().${home}` };
  }
  if (key === "version") {
    const bind = hoister.bind(access, HASS_DOOR);
    return bind === undefined ? undefined : { text: `${bind}.version()` };
  }
  if (key === "language") {
    const bind = hoister.bind(access, translation("language"));
    return bind === undefined ? undefined : { text: `${bind}()`, message: LANGUAGE_WHY };
  }
  return undefined;
}

const knownConfigKey = (key: string): boolean =>
  key in CONFIG_KEYS || key === "version" || key === "language";

function configSites(
  file: SourceFile,
  hooks: readonly CallExpression[],
  bound: ReadonlyMap<string, VariableDeclaration>,
): { read: CallExpression; access: PropertyAccessExpression; viaName: boolean }[] {
  return file.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((read) => {
    const target = read.getExpression();
    const viaHook = Node.isCallExpression(target) && hooks.includes(target);
    const viaName = Node.isIdentifier(target) && bound.has(target.getText());
    const access = read.getParent();
    if (read.getArguments().length || !(viaHook || viaName)) return [];
    if (!Node.isPropertyAccessExpression(access) || access.getExpression() !== read) return [];
    return [{ read, access, viaName }];
  });
}

function dropSpentHooks(
  file: SourceFile,
  bound: ReadonlyMap<string, VariableDeclaration>,
  replaced: ReadonlyMap<string, number>,
  plan: Plan,
): void {
  for (const [name, decl] of bound) {
    const reads = file
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => id.getText() === name && id.getParent() !== decl);
    const statement = decl.getFirstAncestorByKind(SyntaxKind.VariableStatement);
    if (
      reads.length &&
      reads.length === (replaced.get(name) ?? 0) &&
      statement?.getDeclarations().length === 1
    ) {
      plan.edits.push({ ...lineRange(statement), text: "" });
    }
  }
}

function boundHooks(hooks: readonly CallExpression[]): Map<string, VariableDeclaration> {
  const bound = new Map<string, VariableDeclaration>();
  for (const hook of hooks) {
    const decl = hook.getParent();
    if (Node.isVariableDeclaration(decl) && Node.isIdentifier(decl.getNameNode())) {
      bound.set(decl.getName(), decl);
    }
  }
  return bound;
}

function configPlan(file: SourceFile, imports: PlanImports): Plan {
  const plan: Plan = { edits: [], held: [] };
  const hoister = new Hoister(file, imports);
  const hooks = importedCalls(file, DATA_MODULES, "useHassConfig");
  const bound = boundHooks(hooks);
  const replaced = new Map<string, number>();
  for (const { read, access, viaName } of configSites(file, hooks, bound)) {
    const made = configRead(access, hoister);
    if (made === undefined) {
      if (!knownConfigKey(access.getName())) {
        plan.held.push({
          start: access.getStart(),
          status: "fix",
          message: ruleWhy("C-hass-config-keys"),
        });
      }
      continue;
    }
    plan.edits.push({
      start: access.getStart(),
      end: access.getEnd(),
      text: made.text,
      ...(made.message
        ? { status: "check" as const, message: made.message }
        : { status: "done" as const }),
    });
    const target = read.getExpression();
    if (viaName) replaced.set(target.getText(), (replaced.get(target.getText()) ?? 0) + 1);
  }
  dropSpentHooks(file, bound, replaced, plan);
  plan.edits.push(...hoister.edits());
  if (plan.edits.length) imports.prune(DATA_MODULES, "useHassConfig");
  return plan;
}

export const configKeys: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-hass-config-keys", (_file, imports) =>
      configPlan(file, imports),
    );
  },
};

const PRESETS_HELD =
  "Declare these presets on the field.image setting; SDK 2 reads presets only from there.";

function presetNames(arg: ObjectLiteralExpression): string[] {
  return arg.getProperties().flatMap((prop) => {
    if (Node.isShorthandPropertyAssignment(prop) && prop.getName() === "presets")
      return ["presets"];
    if (Node.isPropertyAssignment(prop) && prop.getName() === "presets") {
      const init = prop.getInitializer();
      return init && Node.isIdentifier(init) ? [init.getText()] : [];
    }
    return [];
  });
}

function declaredPresets(file: SourceFile): Set<string> {
  const fields = localsOf(file, [SDK], "field");
  const names = new Set<string>();
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    const arg = call.getArguments()[0];
    const isImage =
      Node.isPropertyAccessExpression(callee) &&
      callee.getName() === "image" &&
      fields.includes(callee.getExpression().getText());
    if (!isImage || !arg || !Node.isObjectLiteralExpression(arg)) continue;
    for (const name of presetNames(arg)) names.add(name);
  }
  return names;
}

const IMAGE_HELD = "imageSrc resolves presets itself; the field.image editor picks them.";

function presetEdits(file: SourceFile, plan: Plan): void {
  for (const call of importedCalls(file, IMAGE_MODULES, "presetValue")) {
    const arg = call.getArguments()[0];
    if (!arg) continue;
    const text = Node.isStringLiteral(arg)
      ? JSON.stringify(`preset:${arg.getLiteralText()}`)
      : `\`preset:\${${arg.getText()}}\``;
    plan.edits.push({ start: call.getStart(), end: call.getEnd(), text, status: "done" });
  }
}

function imageSrcCalls(file: SourceFile, plan: Plan): void {
  const declared = declaredPresets(file);
  for (const call of importedCalls(file, [SDK], "imageSrc")) {
    const [first, second] = call.getArguments();
    if (!first || !second) continue;
    if (Node.isIdentifier(second) && declared.has(second.getText())) {
      plan.edits.push({
        start: first.getEnd(),
        end: second.getEnd(),
        text: "",
        status: "check",
        message: "imageSrc reads presets from the field.image setting that declares them.",
      });
    } else {
      plan.held.push({ start: call.getStart(), status: "fix", message: PRESETS_HELD });
    }
  }
}

export const imageSrcRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-image-src", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const local = () => imports.local("imageSrc", [SDK], SDK);
      for (const call of importedCalls(file, IMAGE_MODULES, "imageUrl")) {
        const name = local();
        if (name === undefined) continue;
        const node = call.getExpression();
        plan.edits.push({ start: node.getStart(), end: node.getEnd(), text: name, status: "done" });
      }
      presetEdits(file, plan);
      imageSrcCalls(file, plan);
      for (const call of importedCalls(file, IMAGE_MODULES, "imagePreset")) {
        plan.held.push({ start: call.getStart(), status: "fix", message: IMAGE_HELD });
      }
      if (plan.edits.length) {
        imports.prune(IMAGE_MODULES, "imageUrl");
        imports.prune(IMAGE_MODULES, "presetValue");
      }
      return plan;
    });
  },
};

const KIND_NOTES: Readonly<Record<string, string>> = {
  input_boolean: "Helpers are switches in SDK 2; this list holds real switches too.",
  script: "Scripts are scenes in SDK 2; this list holds real scenes too.",
};

const COMPUTED = "Read useEntities({ kind }) with a literal kind.";

function literalKey(access: Node): string | undefined {
  if (Node.isPropertyAccessExpression(access)) return access.getName();
  if (Node.isElementAccessExpression(access)) {
    const arg = access.getArgumentExpression();
    return arg && Node.isStringLiteral(arg) ? arg.getLiteralText() : undefined;
  }
  return undefined;
}

const bareFallback = (outer: Node | undefined, access: Node): boolean =>
  Node.isBinaryExpression(outer) &&
  outer.getLeft() === access &&
  outer.getOperatorToken().getKind() === SyntaxKind.QuestionQuestionToken &&
  Node.isArrayLiteralExpression(outer.getRight()) &&
  (outer.getRight() as ArrayLiteralExpression).getElements().length === 0;

/** The rewrite of one `byDomain().kind` read, or the message for why it stays. */
function byKindEdit(call: CallExpression, hoister: Hoister): Edit | string {
  const access = call.getParent();
  const reads = Node.isPropertyAccessExpression(access) || Node.isElementAccessExpression(access);
  if (!reads || access.getExpression() !== call) return COMPUTED;
  const key = literalKey(access);
  if (key === undefined) return COMPUTED;
  const kind = KIND_ALIASES[key] ?? key;
  if (!isKind(kind)) return `${key} is not an entity kind in SDK 2. ${COMPUTED}`;
  const outer = access.getParent();
  const site = bareFallback(outer, access) && outer ? outer : access;
  const views = hoister.bind(site, viewsHoist(kind));
  if (views === undefined) return COMPUTED;
  const note = KIND_NOTES[key];
  return {
    start: site.getStart(),
    end: site.getEnd(),
    text: wrapped(site, `${views}().map((e) => e.id)`),
    ...(note ? { status: "check" as const, message: note } : { status: "done" as const }),
  };
}

export const byKindRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-field-by-kind", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const call of importedCalls(file, DATA_MODULES, "byDomain")) {
        const made = byKindEdit(call, hoister);
        if (typeof made === "string") {
          plan.held.push({ start: call.getStart(), status: "fix", message: made });
        } else plan.edits.push(made);
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "byDomain");
      return plan;
    });
  },
};

function daylightNames(file: SourceFile): Set<string> {
  const names = new Set<string>();
  const hooks = localsOf(file, DATA_MODULES, "useDaylight");
  for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const init = decl.getInitializer();
    if (!init || !Node.isIdentifier(decl.getNameNode())) continue;
    const text = init.getText().replace(/\s+/g, "");
    const viaHook = Node.isCallExpression(init) && hooks.includes(init.getExpression().getText());
    if (viaHook || /^\(\)=>\w+\(\)\.daylight$/.test(text)) names.add(decl.getName());
  }
  return names;
}

export const daylightFields: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-daylight-fields", () => {
      const plan: Plan = { edits: [], held: [] };
      const names = daylightNames(file);
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const receiver = access.getExpression();
        const member = access.getName();
        if (member === "isNight" && Node.isCallExpression(receiver)) {
          const parent = access.getParent();
          const negated =
            Node.isPrefixUnaryExpression(parent) &&
            parent.getOperatorToken() === SyntaxKind.ExclamationToken;
          const site = negated ? parent : access;
          plan.edits.push({
            start: site.getStart(),
            end: site.getEnd(),
            text: wrapped(site, `${receiver.getText()}.phase ${negated ? "!==" : "==="} "night"`),
            status: "done",
          });
        } else if (
          member === "elevation" &&
          Node.isCallExpression(receiver) &&
          Node.isIdentifier(receiver.getExpression()) &&
          names.has(receiver.getExpression().getText())
        ) {
          plan.held.push({
            start: access.getStart(),
            status: "fix",
            message: ruleWhy("C-daylight-fields"),
          });
        }
      }
      return plan;
    });
  },
};

const CALL_SERVICE =
  "A ./hass call needs a control grant for its domain in manifest.capabilities; the build derives none for it.";
const READ_SERVICE =
  "This call returns data. Read it with useForecast or useCalendarEvents; a ./hass call needs a control grant for its domain in manifest.capabilities.";

function serviceReceiver(
  call: CallExpression,
  hooks: readonly CallExpression[],
  bound: ReadonlyMap<string, VariableDeclaration>,
): Node | undefined {
  const access = call.getExpression();
  if (!Node.isPropertyAccessExpression(access) || access.getName() !== "callService") {
    return undefined;
  }
  const receiver = access.getExpression();
  const viaHook = Node.isCallExpression(receiver) && hooks.includes(receiver);
  const viaName = Node.isIdentifier(receiver) && bound.has(receiver.getText());
  return viaHook || viaName ? receiver : undefined;
}

export const callServiceRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-call-service", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const hooks = [
        ...importedCalls(file, [SDK], "useWidgetContext"),
        ...importedCalls(file, DATA_MODULES, "useService"),
      ];
      const bound = boundHooks(hooks);
      const replaced = new Map<string, number>();
      for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const receiver = serviceReceiver(call, hooks, bound);
        if (!receiver) continue;
        const hass = hoister.bind(call, HASS_DOOR);
        if (hass === undefined) continue;
        const service = call.getArguments()[1]?.getText() ?? "";
        const reads = /get_forecasts?|get_events/.test(service);
        plan.edits.push({
          start: receiver.getStart(),
          end: receiver.getEnd(),
          text: hass,
          status: "check",
          message: reads ? READ_SERVICE : CALL_SERVICE,
        });
        if (Node.isIdentifier(receiver)) {
          replaced.set(receiver.getText(), (replaced.get(receiver.getText()) ?? 0) + 1);
        }
      }
      dropSpentHooks(file, bound, replaced, plan);
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) {
        imports.prune([SDK], "useWidgetContext");
        imports.prune(DATA_MODULES, "useService");
      }
      return plan;
    });
  },
};
