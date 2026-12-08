import { isKind, KIND_ALIASES } from "@glasshome/widget-contract";
import {
  type ElementAccessExpression,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  type StringLiteral,
  SyntaxKind,
} from "ts-morph";
import { isTestFile } from "./ast";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, HASS_DOOR, importedCalls, SDK } from "./sdk-kit";
import { callRule, importedReads } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";
import { literalText, viewOf } from "./view-kit";
import { unwrapParens } from "./widget-kit";

const HASS = "@glasshome/widget-sdk/hass";

export const hassRaw = callRule({
  rule: "C-hass-raw",
  hook: "hassMediaUrl",
  modules: DATA_MODULES,
  door: HASS_DOOR,
  callee: (hass) => `${hass}.mediaUrl`,
  held: true,
});

/** The string argument of `field.entity("x")` or `field.entities("x")` when `id` is that `field`. */
function fieldKindWord(id: Node): StringLiteral | undefined {
  const access = id.getParent();
  const call = access?.getParent();
  if (!access || !Node.isPropertyAccessExpression(access) || access.getExpression() !== id)
    return undefined;
  if (!["entity", "entities"].includes(access.getName())) return undefined;
  if (!call || !Node.isCallExpression(call) || call.getExpression() !== access) return undefined;
  const [word] = call.getArguments();
  return word && Node.isStringLiteral(word) ? word : undefined;
}

export const hassField: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-hass-field", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const id of importedReads(file, [SDK], "field")) {
        const word = fieldKindWord(id);
        if (!word) continue;
        const text = word.getLiteralText();
        const alias = KIND_ALIASES[text];
        if (alias !== undefined) {
          const quote = word.getText().slice(0, 1);
          plan.edits.push({
            start: word.getStart(),
            end: word.getEnd(),
            text: `${quote}${alias}${quote}`,
            status: "done",
          });
        } else if (!isKind(text)) {
          const door = imports.local("hassField", [HASS], HASS);
          if (door === undefined) continue;
          plan.edits.push({ start: id.getStart(), end: id.getEnd(), text: door, status: "done" });
        }
      }
      return plan;
    });
  },
};

function entityFields(file: Node): Set<string> {
  const names = new Set<string>();
  for (const prop of file.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    const init = prop.getInitializer();
    if (init && Node.isCallExpression(init) && /\.entity$/.test(init.getExpression().getText())) {
      names.add(prop.getName());
    }
  }
  return names;
}

/** The `props.config.<field>[0]` a `useEntity` target reads, with its owner text, for an entity-setting field. */
function firstOfField(
  target: Node,
  fields: ReadonlySet<string>,
): { body: Node; owner: string } | undefined {
  if (!Node.isArrowFunction(target)) return undefined;
  const body = unwrapParens(target.getBody());
  if (!body) return undefined;
  const first =
    Node.isBinaryExpression(body) &&
    body.getOperatorToken().getKind() === SyntaxKind.QuestionQuestionToken &&
    literalText(body.getRight()) === ""
      ? unwrapParens(body.getLeft())
      : body;
  if (!first || !Node.isElementAccessExpression(first)) return undefined;
  const index = first.getArgumentExpression();
  const owner = first.getExpression();
  const field = /^props\.config\.(\w+)$/.exec(owner.getText())?.[1];
  if (!index || !Node.isNumericLiteral(index) || index.getLiteralValue() !== 0) return undefined;
  if (field === undefined || !fields.has(field)) return undefined;
  return { body: target.getBody(), owner: owner.getText() };
}

export const entityOne: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-one", () => {
      const plan: Plan = { edits: [], held: [] };
      const fields = entityFields(file);
      for (const call of importedCalls(file, [SDK], "useEntity")) {
        const [target] = call.getArguments();
        const found = target ? firstOfField(target, fields) : undefined;
        if (!found) continue;
        plan.edits.push({
          start: found.body.getStart(),
          end: found.body.getEnd(),
          text: found.owner,
          status: "done",
        });
      }
      return plan;
    });
  },
};

const FIELD_OF: Readonly<Record<string, string>> = {
  hvac_mode: "mode",
  preset_mode: "preset",
  fan_mode: "fanMode",
  hvac_action: "activity",
};
const TRANSLATE_HELD =
  "translateState reads mode, preset, fanMode and activity. Read this one through useHass().";

function translateEdits(options: ObjectLiteralExpression, plan: Plan): void {
  for (const prop of options.getProperties()) {
    if (!Node.isPropertyAssignment(prop) || prop.getName() !== "attribute") continue;
    const init = prop.getInitializer();
    const word = init && Node.isStringLiteral(init) ? FIELD_OF[init.getLiteralText()] : undefined;
    if (word === undefined) {
      plan.held.push({ start: prop.getStart(), status: "fix", message: TRANSLATE_HELD });
    } else {
      plan.edits.push({
        start: prop.getStart(),
        end: prop.getEnd(),
        text: `field: "${word}"`,
        status: "done",
      });
    }
  }
}

export const translateField: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-translate-field", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const callee = call.getExpression();
        const name = Node.isPropertyAccessExpression(callee) ? callee.getName() : callee.getText();
        const options = call.getArguments()[1];
        if (name === "translateState" && options && Node.isObjectLiteralExpression(options)) {
          translateEdits(options, plan);
        }
      }
      return plan;
    });
  },
};

const SUPPORTED = "Read e.can.<command> for what the entity supports.";

export const supportedFeatures: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-supported-features", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const name = access.getName();
        const owner = access.getExpression();
        const raw =
          name === "supported_features" &&
          Node.isPropertyAccessExpression(owner) &&
          owner.getName() === "attributes" &&
          Node.isCallExpression(owner.getExpression()) &&
          /\.raw$/.test(owner.getExpression().getText().replace(/\(.*$/s, ""));
        const view = name === "supportedFeatures" && viewOf(owner) !== undefined;
        if (raw || view)
          plan.held.push({ start: access.getStart(), status: "fix", message: SUPPORTED });
      }
      return plan;
    });
  },
};

const ID_SPLIT = /(?:^|[^A-Za-z])(?:id|[a-z]+Id|entity\w*)$/i;
const HA_ID = /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/;
const OPAQUE = "Entity ids are opaque in SDK 2. Read e.kind.";
const LITERAL = "A Home Assistant id in source fails on other homes. Use a field.entity setting.";
const SUN =
  "A Home Assistant id in source fails on other homes. Use a field.entity setting, or read home().daylight from useHome() for the sun.";
const TARGET_HOOKS = ["useEntity", "useEntityCommand"] as const;

function splitIdRead(access: ElementAccessExpression): Node | undefined {
  const call = access.getExpression();
  const arg = access.getArgumentExpression();
  if (!Node.isCallExpression(call) || !arg || !Node.isNumericLiteral(arg)) return undefined;
  const callee = call.getExpression();
  const [sep] = call.getArguments();
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "split") return undefined;
  if (!sep || !Node.isStringLiteral(sep) || sep.getLiteralText() !== ".") return undefined;
  return ID_SPLIT.test(callee.getExpression().getText()) ? access : undefined;
}

function literalTargets(file: SourceFile, plan: Plan): void {
  for (const hook of TARGET_HOOKS) {
    for (const call of importedCalls(file, [SDK], hook)) {
      const [target] = call.getArguments();
      const body = target && Node.isArrowFunction(target) ? unwrapParens(target.getBody()) : target;
      if (!body || !Node.isStringLiteral(body) || !HA_ID.test(body.getLiteralText())) continue;
      plan.held.push({
        start: body.getStart(),
        status: "fix",
        message: body.getLiteralText() === "sun.sun" ? SUN : LITERAL,
      });
    }
  }
}

export const opaqueIds: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-opaque-ids", () => {
      const plan: Plan = { edits: [], held: [] };
      if (!isTestFile(ctx, file)) {
        for (const access of file.getDescendantsOfKind(SyntaxKind.ElementAccessExpression)) {
          const read = splitIdRead(access);
          if (read) plan.held.push({ start: read.getStart(), status: "fix", message: OPAQUE });
        }
      }
      literalTargets(file, plan);
      return plan;
    });
  },
};
