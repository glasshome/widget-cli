import { ON_MEANING, STATE_WORDS } from "@glasshome/widget-contract";
import {
  type BinaryExpression,
  type CallExpression,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, importedCalls } from "./sdk-kit";
import { wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { asOperand, ruleWhy } from "./solid-kit";
import { literalText, paren, viewOf, viewOfType } from "./view-kit";
import { unwrapParens } from "./widget-kit";

const LIVE_HELD = "SDK 2 reports no reading as state null. Compare the view's state with null.";
const REACH_HELD = "unavailable never arrives as a state in SDK 2. Read the view's reach.";
const SDK1_ACTIVE = new Set(["on", "open", "locked", "home", "playing", "active"]);

/** Kinds whose every state word reads on in SDK 2 exactly when SDK 1's isEntityActive read it active. */
const SAME_ON = new Set(
  Object.entries(STATE_WORDS).flatMap(([kind, words]) => {
    const meaning = (
      ON_MEANING as Record<string, readonly string[] | { except: readonly string[] }>
    )[kind];
    if (!words || !meaning) return [];
    const on = (word: string) =>
      Array.isArray(meaning)
        ? meaning.includes(word)
        : !("except" in meaning && meaning.except.includes(word));
    return words.every((word) => on(word) === SDK1_ACTIVE.has(word)) ? [kind] : [];
  }),
);
const WORDS = new Set(["unavailable", "unknown"]);
const EQUAL = new Set([SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.EqualsEqualsToken]);
const UNEQUAL = new Set([
  SyntaxKind.ExclamationEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
]);

interface Check {
  node: Node;
  subject: Node;
  word: string;
  equal: boolean;
}

function checkOf(node: Node): Check | undefined {
  const bin = unwrapParens(node);
  if (!bin || !Node.isBinaryExpression(bin)) return undefined;
  const op = bin.getOperatorToken().getKind();
  const equal = EQUAL.has(op);
  if (!equal && !UNEQUAL.has(op)) return undefined;
  for (const [subject, literal] of [
    [bin.getLeft(), bin.getRight()],
    [bin.getRight(), bin.getLeft()],
  ] as const) {
    if (Node.isStringLiteral(literal) && WORDS.has(literal.getLiteralText())) {
      return { node: bin, subject, word: literal.getLiteralText(), equal };
    }
  }
  return undefined;
}

function viewState(subject: Node): Node | undefined {
  const expr = unwrapParens(subject);
  return expr &&
    Node.isPropertyAccessExpression(expr) &&
    expr.getName() === "state" &&
    viewOf(expr.getExpression())
    ? expr
    : undefined;
}

function chainOf(node: Node, op: SyntaxKind): Node[] {
  return Node.isBinaryExpression(node) && node.getOperatorToken().getKind() === op
    ? [...chainOf(node.getLeft(), op), ...chainOf(node.getRight(), op)]
    : [node];
}

interface Pair {
  first: Check;
  second: Check;
  from: Node;
  to: Node;
}

/** The adjacent operands of one `&&` or `||` chain that test the same subject against both words. */
function chainPairs(bin: BinaryExpression, op: SyntaxKind): Pair[] {
  const found: Pair[] = [];
  const operands = chainOf(bin, op);
  for (let i = 0; i + 1 < operands.length; i += 1) {
    const a = operands[i];
    const b = operands[i + 1];
    const first = a && checkOf(a);
    const second = b && checkOf(b);
    if (!a || !b || !first || !second) continue;
    const together =
      first.equal === second.equal &&
      first.equal === (op === SyntaxKind.BarBarToken) &&
      first.word !== second.word &&
      first.subject.getText() === second.subject.getText();
    if (!together) continue;
    found.push({ first, second, from: a, to: b });
    i += 1;
  }
  return found;
}

function pairsIn(root: Node): Pair[] {
  const found: Pair[] = [];
  for (const bin of root.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
    const op = bin.getOperatorToken().getKind();
    if (op !== SyntaxKind.AmpersandAmpersandToken && op !== SyntaxKind.BarBarToken) continue;
    const parent = bin.getParent();
    if (Node.isBinaryExpression(parent) && parent.getOperatorToken().getKind() === op) continue;
    found.push(...chainPairs(bin, op));
  }
  return found;
}

const pairedChecks = (root: Node): Set<Node> =>
  new Set(pairsIn(root).flatMap((p) => [p.first.node, p.second.node]));

function simpleSubject(node: Node): boolean {
  if (Node.isIdentifier(node)) return true;
  if (Node.isPropertyAccessExpression(node)) return simpleSubject(node.getExpression());
  return (
    Node.isCallExpression(node) &&
    node.getArguments().length === 0 &&
    simpleSubject(node.getExpression())
  );
}

function pairEdits(file: Node, plan: Plan): void {
  for (const pair of pairsIn(file)) {
    const state = viewState(pair.first.subject);
    if (state) {
      plan.edits.push({
        start: pair.from.getStart(),
        end: pair.to.getEnd(),
        text: `${pair.first.subject.getText()} ${pair.first.equal ? "===" : "!=="} null`,
        status: "done",
      });
    } else {
      plan.held.push({ start: pair.from.getStart(), status: "fix", message: LIVE_HELD });
    }
  }
}

function includesEdit(call: CallExpression, plan: Plan): void {
  const callee = call.getExpression();
  const list = Node.isPropertyAccessExpression(callee)
    ? unwrapParens(callee.getExpression())
    : undefined;
  const [arg] = call.getArguments();
  if (!list || !arg || !Node.isArrayLiteralExpression(list)) return;
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "includes") return;
  const words = list
    .getElements()
    .map((el) => (Node.isStringLiteral(el) ? el.getLiteralText() : ""));
  if (!words.some((w) => WORDS.has(w))) return;
  const state = viewState(arg);
  const both = words.length === 2 && words.every((w) => WORDS.has(w)) && words[0] !== words[1];
  if (state && both) {
    plan.edits.push({
      start: call.getStart(),
      end: call.getEnd(),
      text: paren(call, `${arg.getText()} === null`),
      status: "done",
    });
  } else {
    plan.held.push({
      start: call.getStart(),
      status: "fix",
      message: both ? LIVE_HELD : REACH_HELD,
    });
  }
}

export const fieldLive: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-field-live", () => {
      const plan: Plan = { edits: [], held: [] };
      pairEdits(file, plan);
      for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        includesEdit(call, plan);
      }
      return plan;
    });
  },
};

function ownWords(subject: Node): boolean {
  const type = subject.getType();
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  return members.every((member) => member.isStringLiteral());
}

function lone(file: Node): Check[] {
  const skip = pairedChecks(file);
  return file
    .getDescendantsOfKind(SyntaxKind.BinaryExpression)
    .map(checkOf)
    .filter((c): c is Check => c !== undefined && !skip.has(c.node) && !ownWords(c.subject));
}

function reachEdit(check: Check): Edit | undefined {
  const state = viewState(check.subject);
  if (!state || !Node.isPropertyAccessExpression(state) || !simpleSubject(state)) return undefined;
  const owner = `${state.getExpression().getText()}${state.hasQuestionDotToken() ? "?." : "."}`;
  const op = check.equal ? "===" : "!==";
  const text =
    check.word === "unavailable"
      ? `${owner}reach ${op} "offline"`
      : check.equal
        ? paren(check.node, `${state.getText()} === null && ${owner}reach !== "offline"`)
        : paren(check.node, `${state.getText()} !== null || ${owner}reach === "offline"`);
  return {
    start: check.node.getStart(),
    end: check.node.getEnd(),
    text: check.word === "unavailable" ? wrapped(check.node, text) : text,
    status: "done",
  };
}

export const fieldReach: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-field-reach", () => {
      const plan: Plan = { edits: [], held: [] };
      const handled = new Set<Node>();
      for (const check of lone(file)) {
        if (handled.has(check.node)) continue;
        handled.add(check.node);
        const edit = reachEdit(check);
        if (edit) plan.edits.push(edit);
        else plan.held.push({ start: check.node.getStart(), status: "fix", message: REACH_HELD });
      }
      for (const stmt of file.getDescendantsOfKind(SyntaxKind.SwitchStatement)) {
        const cased = stmt
          .getCaseBlock()
          .getClauses()
          .some((c) => Node.isCaseClause(c) && WORDS.has(literalText(c.getExpression()) ?? ""));
        if (cased) plan.held.push({ start: stmt.getStart(), status: "fix", message: REACH_HELD });
      }
      return plan;
    });
  },
};

const ACTIVE = "isEntityActive";
const COUNT = "countActiveEntities";

const carefulNote = (kind: string | undefined) =>
  kind !== undefined && SAME_ON.has(kind)
    ? { status: "done" as const }
    : { status: "check" as const, message: ruleWhy("C-entity-field-on") };

function activeEdits(file: SourceFile, plan: Plan): void {
  for (const call of importedCalls(file, DATA_MODULES, ACTIVE)) {
    const [arg] = call.getArguments();
    if (!arg || call.getArguments().length !== 1) continue;
    const kind = viewOf(arg)?.kind;
    plan.edits.push({
      start: call.getStart(),
      end: call.getEnd(),
      text: `(${asOperand(arg)}?.on ?? false)`,
      ...carefulNote(kind),
    });
  }
}

function countEdits(file: SourceFile, plan: Plan): void {
  for (const call of importedCalls(file, DATA_MODULES, COUNT)) {
    const [arg] = call.getArguments();
    const element = arg?.getType().getNonNullableType().getArrayElementType();
    const view = element && viewOfType(element);
    if (!arg || call.getArguments().length !== 1 || !view) continue;
    const param = /\be\b/.test(arg.getText()) ? "entity" : "e";
    plan.edits.push({
      start: call.getStart(),
      end: call.getEnd(),
      text: `${asOperand(arg)}.filter((${param}) => ${param}.on).length`,
      ...carefulNote(view.kind),
    });
  }
}

export const fieldOn: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-field-on", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      activeEdits(file, plan);
      countEdits(file, plan);
      if (plan.edits.length) {
        imports.prune(DATA_MODULES, ACTIVE);
        imports.prune(DATA_MODULES, COUNT);
      }
      return plan;
    });
  },
};
