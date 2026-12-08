import { KIND_ALIASES } from "@glasshome/widget-contract";
import { Node, SyntaxKind } from "ts-morph";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, HASS_DOOR, Hoister, importedCalls } from "./sdk-kit";
import { wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { asOperand } from "./solid-kit";
import {
  type AttributeRead,
  attributeRead,
  fieldRow,
  isWriteTarget,
  keyAccess,
  paren,
  type ViewField,
  viewOf,
} from "./view-kit";
import { unwrapParens } from "./widget-kit";

const RAW_HELD =
  "Attributes are Home Assistant's own data in SDK 2. Call useHass() in the component and read hass.raw(e)?.attributes.";
const ALL_ATTRIBUTES =
  "A view has no attributes in SDK 2. Read its typed fields, or hass.raw(e)?.attributes for what only Home Assistant keeps.";
const WHOLE_PERCENT = (field: string) =>
  `${field} is a whole percent where the attribute scaled by hand kept its fraction. Check the number shown.`;
const REGISTRY = new Set(["uniqueId", "entityCategory", "translationKey", "iconSource", "context"]);
const UNIQUE_ID_GONE = "uniqueId is not available to widgets in SDK 2.";
const REGISTRY_HELD =
  "Registry fields are Home Assistant's own data in SDK 2. Call useHass() in the component and read hass.raw(e)?.<field>.";
const DOMAIN_ALIAS = (word: string) =>
  `${word} reads as ${KIND_ALIASES[word] ?? "another kind"} in SDK 2, so e.kind never equals it. Compare the kind you mean.`;
const DOMAIN_READ =
  "kind reads input_boolean as switch and script as scene. Check this read still means what it did.";

function fieldText(read: AttributeRead, row: ViewField): string {
  const dot = read.optional ? "?." : ".";
  const base = `${read.receiver.getText()}${dot}${String(row.field)}`;
  return row.part === undefined ? base : `${base}?.${row.part}`;
}

interface Scaled {
  node: Node;
  zero: boolean;
}

function scaledNode(read: Node, scale: number): Scaled | undefined {
  let node: Node = read;
  let factor = 1;
  let zero = false;
  for (;;) {
    let parent = node.getParent();
    let via: Node = node;
    while (parent && Node.isParenthesizedExpression(parent)) {
      via = parent;
      parent = parent.getParent();
    }
    if (!parent || !Node.isBinaryExpression(parent)) return undefined;
    const op = parent.getOperatorToken().getKind();
    const left = parent.getLeft() === via;
    const other = unwrapParens(left ? parent.getRight() : parent.getLeft());
    if (!other || !Node.isNumericLiteral(other)) return undefined;
    const n = other.getLiteralValue();
    const fallback = op === SyntaxKind.QuestionQuestionToken || op === SyntaxKind.BarBarToken;
    if (fallback && left && n === 0 && factor === 1) zero = true;
    else if (op === SyntaxKind.AsteriskToken) factor *= n;
    else if (op === SyntaxKind.SlashToken && left) factor /= n;
    else return undefined;
    node = parent;
    if (!fallback && Math.abs(factor - scale) < 1e-9 * Math.max(1, Math.abs(scale))) {
      return { node, zero };
    }
  }
}

function roundedDirectly(node: Node): boolean {
  let parent = node.getParent();
  while (parent && Node.isParenthesizedExpression(parent)) parent = parent.getParent();
  return (
    parent !== undefined &&
    Node.isCallExpression(parent) &&
    parent.getExpression().getText() === "Math.round"
  );
}

export const viewFields: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-view-fields", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const read = attributeRead(access);
        if (!read || isWriteTarget(read.read)) continue;
        const kind = viewOf(read.receiver)?.kind;
        if (read.key === undefined) {
          plan.held.push({ start: access.getStart(), status: "fix", message: ALL_ATTRIBUTES });
          continue;
        }
        const row = fieldRow(kind, read.key);
        const scaled = row?.scale === undefined ? undefined : scaledNode(read.read, row.scale);
        if (row && (row.scale === undefined || scaled)) {
          const target = scaled?.node ?? read.read;
          const message =
            row.note ?? (row.scale === undefined ? undefined : WHOLE_PERCENT(String(row.field)));
          const careful = message !== undefined && !(scaled && roundedDirectly(scaled.node));
          const text = fieldText(read, row);
          plan.edits.push({
            start: target.getStart(),
            end: target.getEnd(),
            text: scaled?.zero ? paren(target, `${text} ?? 0`) : text,
            status: careful ? "check" : "done",
            ...(careful ? { message } : {}),
          });
          continue;
        }
        const bound = hoister.bind(read.read, HASS_DOOR);
        if (bound === undefined) {
          plan.held.push({ start: read.read.getStart(), status: "fix", message: RAW_HELD });
          continue;
        }
        plan.edits.push({
          start: read.read.getStart(),
          end: read.read.getEnd(),
          text: `${bound}.raw(${read.receiver.getText()})?.attributes${keyAccess(read.key)}`,
          status: "check",
          message: TO_FIELD,
        });
      }
      plan.edits.push(...hoister.edits());
      return plan;
    });
  },
};

export const registryFields: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-registry-fields", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        if (!REGISTRY.has(access.getName()) || isWriteTarget(access)) continue;
        if (!viewOf(access.getExpression())) continue;
        if (access.getName() === "uniqueId") {
          plan.held.push({ start: access.getStart(), status: "fix", message: UNIQUE_ID_GONE });
          continue;
        }
        const bound = hoister.bind(access, HASS_DOOR);
        if (bound === undefined) {
          plan.held.push({ start: access.getStart(), status: "fix", message: REGISTRY_HELD });
          continue;
        }
        plan.edits.push({
          start: access.getStart(),
          end: access.getEnd(),
          text: `${bound}.raw(${access.getExpression().getText()})?.${access.getName()}`,
          status: "done",
        });
      }
      plan.edits.push(...hoister.edits());
      return plan;
    });
  },
};

const TO_FIELD = "Move to the typed field for this kind.";
const LIFTED_RAW =
  "A computed key can name friendly_name, unit_of_measurement, device_class or icon, which are fields of the view and not in the raw attributes.";

export const attributeReadRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-attribute-read", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const call of importedCalls(file, DATA_MODULES, "getEntityAttribute")) {
        const [entity, key, fallback] = call.getArguments();
        if (!entity || !key || call.getArguments().length > 3) continue;
        const kind = viewOf(entity)?.kind;
        const literal = Node.isStringLiteral(key) ? key.getLiteralText() : undefined;
        const row = literal === undefined ? undefined : fieldRow(kind, literal);
        const tail = fallback ? ` ?? ${asOperand(fallback)}` : "";
        const receiver = asOperand(entity);
        if (row && row.scale === undefined) {
          const body = `${receiver}?.${String(row.field)}${row.part === undefined ? "" : `?.${row.part}`}`;
          plan.edits.push({
            start: call.getStart(),
            end: call.getEnd(),
            text: wrapped(call, `${body}${tail}`),
            status: row.note ? "check" : "done",
            ...(row.note ? { message: row.note } : {}),
          });
          continue;
        }
        const bound = hoister.bind(call, HASS_DOOR);
        if (bound === undefined) {
          plan.held.push({ start: call.getStart(), status: "fix", message: RAW_HELD });
          continue;
        }
        const lifted =
          literal === undefined ||
          ["friendly_name", "unit_of_measurement", "device_class", "icon"].includes(literal);
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: wrapped(
            call,
            `${bound}.raw(${entity.getText()})?.attributes${literal === undefined ? `[${key.getText()}]` : keyAccess(literal)}${tail}`,
          ),
          status: "check" as const,
          message: lifted && literal === undefined ? LIFTED_RAW : TO_FIELD,
        });
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "getEntityAttribute");
      return plan;
    });
  },
};

export const pictureRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-picture", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of importedCalls(file, DATA_MODULES, "hassMediaUrl")) {
        const [arg] = call.getArguments();
        const access = arg && unwrapParens(arg);
        const read =
          access && Node.isPropertyAccessExpression(access)
            ? attributeRead(access.getExpression())
            : undefined;
        if (!access || !read || read.read !== access || read.key !== "entity_picture") continue;
        if (call.getArguments().length !== 1) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: wrapped(call, `${read.receiver.getText()}${read.optional ? "?." : "."}picture`),
          status: "done",
        });
      }
      if (plan.edits.length) imports.prune(DATA_MODULES, "hassMediaUrl");
      return plan;
    });
  },
};

function comparedLiteral(access: Node): string | undefined {
  const parent = access.getParent();
  if (Node.isBinaryExpression(parent)) {
    const op = parent.getOperatorToken().getKind();
    if (
      ![
        SyntaxKind.EqualsEqualsEqualsToken,
        SyntaxKind.ExclamationEqualsEqualsToken,
        SyntaxKind.EqualsEqualsToken,
        SyntaxKind.ExclamationEqualsToken,
      ].includes(op)
    ) {
      return undefined;
    }
    const other = parent.getLeft() === access ? parent.getRight() : parent.getLeft();
    return Node.isStringLiteral(other) ? other.getLiteralText() : undefined;
  }
  return undefined;
}

function caseLiterals(access: Node): string[] {
  const parent = access.getParent();
  if (!Node.isSwitchStatement(parent) || parent.getExpression() !== access) return [];
  return parent
    .getCaseBlock()
    .getClauses()
    .flatMap((clause) => {
      if (!Node.isCaseClause(clause)) return [];
      const expr = clause.getExpression();
      return Node.isStringLiteral(expr) ? [expr.getLiteralText()] : [];
    });
}

export const viewKind: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-view-kind", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        if (access.getName() !== "domain" || isWriteTarget(access)) continue;
        const view = viewOf(access.getExpression());
        if (!view) continue;
        const words = [comparedLiteral(access), ...caseLiterals(access)].filter(
          (w): w is string => w !== undefined,
        );
        const alias = words.find((word) => word in KIND_ALIASES);
        if (alias !== undefined) {
          plan.held.push({ start: access.getStart(), status: "fix", message: DOMAIN_ALIAS(alias) });
          continue;
        }
        const edit: Edit = {
          start: access.getNameNode().getStart(),
          end: access.getNameNode().getEnd(),
          text: "kind",
        };
        const sure =
          words.length > 0 || (view.kind !== undefined && !["switch", "scene"].includes(view.kind));
        plan.edits.push(
          sure ? { ...edit, status: "done" } : { ...edit, status: "check", message: DOMAIN_READ },
        );
      }
      for (const pattern of file.getDescendantsOfKind(SyntaxKind.BindingElement)) {
        const names = pattern.getPropertyNameNode()?.getText() ?? pattern.getName();
        const holder = pattern.getParent()?.getParent();
        const init = Node.isVariableDeclaration(holder) ? holder.getInitializer() : undefined;
        if (names !== "domain" || !init || !viewOf(init)) continue;
        plan.held.push({ start: pattern.getStart(), status: "fix", message: DOMAIN_READ });
      }
      return plan;
    });
  },
};
