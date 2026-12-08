import {
  type CallExpression,
  type Expression,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import {
  DATA_MODULES,
  HASS_DOOR,
  HOME,
  Hoister,
  importedCalls,
  scopeFunction,
  SDK,
} from "./sdk-kit";
import { callRule, importedReads, lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { CORE, flushHits, type Pending, ruleWhy } from "./solid-kit";

const hassUnits = callRule({
  rule: "C-hass-units",
  hook: "useCurrency",
  modules: DATA_MODULES,
  door: HOME,
  text: (call, home) => wrapped(call, `() => ${home}().currency`),
});

const unitSystem = callRule({
  rule: "C-hass-units",
  hook: "useUnitSystem",
  modules: DATA_MODULES,
  door: HOME,
  text: (call, home) => wrapped(call, `() => ${home}().units`),
});

export const hassUnitsRule: RuleImpl = {
  source(file, ctx) {
    return [...(hassUnits.source?.(file, ctx) ?? []), ...(unitSystem.source?.(file, ctx) ?? [])];
  },
};

export const temperatureUnit = callRule({
  rule: "C-temperature-unit",
  hook: "useTemperatureUnit",
  modules: DATA_MODULES,
  door: HOME,
  text: (call, home) => wrapped(call, `() => ${home}().units.temperature`),
});

export const mediaUrl = callRule({
  rule: "C-media-url",
  hook: "mediaUrl",
  modules: [SDK],
  rename: "imageSrc",
});

const STORE_ARRAY =
  "useEntities returns an array of views, not a record keyed by id, and subscribes every entity. Object.keys, Object.values, Object.entries and [id] reads of the result must change; read each view's id and fields.";
const STORE_GONE =
  "useStore has no SDK 2 form. Read what you need with useEntities, useHome or useHass.";

function recordReads(file: SourceFile): Node[] {
  const found: Node[] = [];
  for (const call of importedCalls(file, [SDK], "useEntities")) {
    const arg = call.getArguments()[0];
    const decl = call.getParent();
    if (!arg || !Node.isObjectLiteralExpression(arg) || arg.getProperties().length) continue;
    if (!Node.isVariableDeclaration(decl) || !Node.isIdentifier(decl.getNameNode())) continue;
    for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (id.getText() !== decl.getName() || id === decl.getNameNode()) continue;
      const read = id.getParent();
      if (!Node.isCallExpression(read) || read.getExpression() !== id) continue;
      const user = read.getParent();
      const walked =
        Node.isElementAccessExpression(user) ||
        (Node.isCallExpression(user) &&
          ["Object.keys", "Object.values", "Object.entries"].includes(
            user.getExpression().getText(),
          ));
      if (walked) found.push(read);
    }
  }
  return found;
}

const MEDIA_STORE_HELD = "Registries are host data; useHome serves areas only.";

function storeRead(file: SourceFile) {
  return importedReads(file, DATA_MODULES, "state");
}

function pathText(add: Expression): string | undefined {
  if (Node.isTemplateExpression(add)) return undefined;
  return add.getText();
}

function hassUrlRemainder(access: Node): { site: Node; path: string } | undefined {
  const parent = access.getParent();
  if (Node.isBinaryExpression(parent) && parent.getLeft() === access) {
    if (parent.getOperatorToken().getKind() !== SyntaxKind.PlusToken) return undefined;
    const outer = parent.getParent();
    if (
      Node.isBinaryExpression(outer) &&
      outer.getLeft() === parent &&
      outer.getOperatorToken().getKind() === SyntaxKind.PlusToken
    ) {
      return undefined;
    }
    const path = pathText(parent.getRight());
    return path === undefined ? undefined : { site: parent, path };
  }
  const span = parent?.getParent();
  if (
    Node.isTemplateSpan(parent) &&
    Node.isTemplateExpression(span) &&
    span.getHead().getLiteralText() === ""
  ) {
    const spans = span.getTemplateSpans();
    if (spans[0] !== parent) return undefined;
    const first = parent.getLiteral().getLiteralText();
    if (spans.length === 1) return { site: span, path: JSON.stringify(first) };
    const second = spans[1];
    if (
      spans.length === 2 &&
      first === "" &&
      second &&
      second.getLiteral().getLiteralText() === ""
    ) {
      return { site: span, path: second.getExpression().getText() };
    }
  }
  return undefined;
}

export const storeRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-store", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const call of importedCalls(file, DATA_MODULES, "useStore")) {
        const arg = call.getArguments()[0];
        const param = arg && Node.isArrowFunction(arg) ? arg.getParameters()[0] : undefined;
        const body = arg && Node.isArrowFunction(arg) ? arg.getBody() : undefined;
        const all =
          param !== undefined &&
          body !== undefined &&
          Node.isPropertyAccessExpression(body) &&
          body.getExpression().getText() === param.getName() &&
          body.getName() === "entities";
        const local = all ? imports.local("useEntities", [SDK], SDK) : undefined;
        if (local === undefined) {
          plan.held.push({ start: call.getStart(), status: "fix", message: STORE_GONE });
          continue;
        }
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: `${local}({})`,
          status: "check",
          message: STORE_ARRAY,
        });
      }
      for (const read of recordReads(file)) {
        plan.held.push({ start: read.getStart(), status: "fix", message: STORE_ARRAY });
      }
      for (const id of storeRead(file)) {
        const access = id.getParent();
        if (!Node.isPropertyAccessExpression(access) || access.getExpression() !== id) {
          plan.held.push({ start: id.getStart(), status: "fix", message: MEDIA_STORE_HELD });
          continue;
        }
        if (access.getName() === "areas") continue;
        const found = access.getName() === "hassUrl" ? hassUrlRemainder(access) : undefined;
        const bound = found ? hoister.bind(found.site, HASS_DOOR) : undefined;
        if (found && bound !== undefined) {
          plan.edits.push({
            start: found.site.getStart(),
            end: found.site.getEnd(),
            text: `${bound}.mediaUrl(${found.path})`,
            status: "check",
            message:
              "hass.mediaUrl maps a path the way hassUrl + path did, and an absolute URL through the proxy.",
          });
        } else {
          plan.held.push({ start: access.getStart(), status: "fix", message: MEDIA_STORE_HELD });
        }
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) {
        imports.prune(DATA_MODULES, "useStore");
        imports.prune(DATA_MODULES, "state");
      }
      return plan;
    });
  },
};

function objectText(object: ObjectLiteralExpression, from: string, to: string): string {
  const prop = object
    .getProperties()
    .find((p) => Node.isPropertyAssignment(p) && p.getName() === from);
  if (!prop || !Node.isPropertyAssignment(prop)) return object.getText();
  const name = prop.getNameNode();
  const base = object.getStart();
  const text = object.getText();
  return text.slice(0, name.getStart() - base) + to + text.slice(name.getEnd() - base);
}

function sameText(a: Node, b: Node | undefined): boolean {
  return b !== undefined && a.getText().replace(/\s+/g, "") === b.getText().replace(/\s+/g, "");
}

function statementCalls(file: SourceFile, name: string, via?: "onCleanup"): CallExpression[] {
  const found: CallExpression[] = [];
  for (const statement of file.getDescendantsOfKind(SyntaxKind.ExpressionStatement)) {
    const call = statement.getExpression();
    if (!Node.isCallExpression(call)) continue;
    if (!via && importedCalls(file, DATA_MODULES, name).includes(call)) found.push(call);
    if (via) {
      const arrow = call.getArguments()[0];
      const inner = arrow && Node.isArrowFunction(arrow) ? arrow.getBody() : undefined;
      const ours = call.getExpression().getText() === via && inner && Node.isCallExpression(inner);
      if (ours && importedCalls(file, DATA_MODULES, name).includes(inner)) found.push(inner);
    }
  }
  return found;
}

const SPLIT = "useHistory tracks while mounted; call it where the history is read.";
const MERGED = "The track and untrack calls became useHistory, which tracks while mounted.";

export const historyRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-history", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const tracks = statementCalls(file, "trackEntityHistory");
      const untracks = statementCalls(file, "untrackEntityHistory", "onCleanup");
      const used = new Set<Node>();
      const local = () => imports.local("useHistory", [SDK], SDK);
      for (const read of [
        ...importedCalls(file, DATA_MODULES, "useEntityHistory"),
        ...importedCalls(file, DATA_MODULES, "useEntityStatistics"),
      ]) {
        const [target, own] = read.getArguments();
        const name = local();
        if (!target || name === undefined) continue;
        const scope = scopeFunction(read);
        const track = tracks.find(
          (t) => scopeFunction(t) === scope && sameText(target, t.getArguments()[0]),
        );
        const untrack = untracks.find(
          (u) => scopeFunction(u) === scope && sameText(target, u.getArguments()[0]),
        );
        const merged = track !== undefined && untrack !== undefined;
        const opts = own ?? (merged ? track.getArguments()[1] : undefined);
        const statistics = read.getExpression().getText().includes("Statistics");
        let optionText = opts?.getText();
        let status: Edit["status"] = merged ? "check" : "done";
        if (statistics && opts && Node.isObjectLiteralExpression(opts)) {
          optionText = objectText(opts, "period", "every");
        } else if (statistics && opts) {
          status = "check";
        }
        const accessor = Node.isArrowFunction(target)
          ? target.getText()
          : `() => ${target.getText()}`;
        plan.edits.push({
          start: read.getStart(),
          end: read.getEnd(),
          text: `${name}(${accessor}${optionText === undefined ? "" : `, ${optionText}`})`,
          status,
          ...(status === "check"
            ? { message: statistics ? "period is every in SDK 2." : MERGED }
            : {}),
        });
        if (merged) {
          for (const stray of [track, untrack]) {
            used.add(stray);
            const statement = stray.getFirstAncestorByKind(SyntaxKind.ExpressionStatement);
            if (statement) plan.edits.push({ ...lineRange(statement), text: "" });
          }
        }
      }
      for (const stray of [...tracks, ...untracks]) {
        if (!used.has(stray))
          plan.held.push({ start: stray.getStart(), status: "fix", message: SPLIT });
      }
      if (plan.edits.length) {
        for (const name of [
          "useEntityHistory",
          "useEntityStatistics",
          "trackEntityHistory",
          "untrackEntityHistory",
        ]) {
          imports.prune(DATA_MODULES, name);
        }
        imports.prune([CORE], "onCleanup");
      }
      return plan;
    });
  },
};

export const forecastsRule: RuleImpl = {
  source(file, ctx) {
    const pending: Pending[] = [
      ...importedCalls(file, DATA_MODULES, "getForecasts").map((node) => ({
        node,
        status: "fix" as const,
        message: 'Use useForecast(() => id, ["daily"]) in the component; it returns an accessor.',
      })),
      ...importedCalls(file, DATA_MODULES, "useForecast")
        .filter((call) => call.getArguments().length === 1)
        .map((node) => ({ node, status: "fix" as const, message: ruleWhy("C-forecasts") })),
    ];
    return flushHits(ctx, file, "C-forecasts", pending);
  },
};

const TARGET_HOOKS = ["useEntity", "useHistory", "useForecast", "useCalendarEvents"] as const;

function plainTarget(arg: Node): boolean {
  if (Node.isArrowFunction(arg) || Node.isFunctionExpression(arg)) return false;
  const type = arg.getType();
  if (type.getNonNullableType().getCallSignatures().length) return false;
  if (type.isAny() || type.isUnknown()) {
    return (
      Node.isPropertyAccessExpression(arg) ||
      Node.isElementAccessExpression(arg) ||
      Node.isStringLiteral(arg) ||
      Node.isNoSubstitutionTemplateLiteral(arg) ||
      Node.isTemplateExpression(arg)
    );
  }
  return true;
}

export const entityTarget: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-target", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const hook of TARGET_HOOKS) {
        for (const call of importedCalls(file, DATA_MODULES, hook)) {
          const arg = call.getArguments()[0];
          if (!arg || !plainTarget(arg)) continue;
          plan.edits.push({
            start: arg.getStart(),
            end: arg.getEnd(),
            text: `() => ${arg.getText()}`,
            status: "done",
          });
        }
      }
      return plan;
    });
  },
};
