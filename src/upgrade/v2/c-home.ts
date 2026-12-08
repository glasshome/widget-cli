import {
  type CallExpression,
  Node,
  type PropertyAccessExpression,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, HOME, Hoister, importedCalls } from "./sdk-kit";
import { callRule, importedReads, lineRange, wrapped } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";

export const homeDaylight = callRule({
  rule: "C-home-daylight",
  hook: "useDaylight",
  modules: DATA_MODULES,
  door: HOME,
  text: (call, home) => wrapped(call, `() => ${home}().daylight`),
});

export const homeZonedTime = callRule({
  rule: "C-home-zoned-time",
  hook: "zonedTime",
  modules: DATA_MODULES,
  door: HOME,
  callee: (home) => `${home}().time`,
});

function areaTarget(arg: Node | undefined): string | undefined {
  if (!arg) return undefined;
  if (Node.isArrowFunction(arg) && arg.getParameters().length === 0) {
    const body = arg.getBody();
    return Node.isBlock(body) ? undefined : body.getText();
  }
  if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) return arg.getText();
  const type = arg.getType();
  if (type.isAny() || type.isUnknown()) return undefined;
  if (type.getNonNullableType().getCallSignatures().length) return `${arg.getText()}()`;
  return type.getNonNullableType().isString() || type.getNonNullableType().isStringLiteral()
    ? arg.getText()
    : undefined;
}

export const homeArea: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-home-area", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const call of importedCalls(file, DATA_MODULES, "useArea")) {
        const target = areaTarget(call.getArguments()[0]);
        const bound = target === undefined ? undefined : hoister.bind(call, HOME);
        if (target === undefined || bound === undefined) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: wrapped(call, `() => ${bound}().area(${target})`),
          status: "done",
        });
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "useArea");
      return plan;
    });
  },
};

function areasRead(file: SourceFile) {
  return importedReads(file, DATA_MODULES, "state").flatMap((id) => {
    const access = id.getParent();
    if (!Node.isPropertyAccessExpression(access) || access.getExpression() !== id) return [];
    return access.getName() === "areas" ? [access] : [];
  });
}

function areasEdit(access: PropertyAccessExpression, hoister: Hoister): Edit | undefined {
  const parent = access.getParent();
  const values =
    Node.isCallExpression(parent) &&
    parent.getArguments()[0] === access &&
    parent.getArguments().length === 1 &&
    parent.getExpression().getText() === "Object.values";
  const keyed = Node.isElementAccessExpression(parent) && parent.getExpression() === access;
  if (!(values || keyed)) return undefined;
  const bound = hoister.bind(parent, HOME);
  if (bound === undefined) return undefined;
  const arg = keyed ? parent.getArgumentExpression() : undefined;
  if (keyed && !arg) return undefined;
  return {
    start: parent.getStart(),
    end: parent.getEnd(),
    text: keyed ? `${bound}().area(${arg?.getText()})` : `${bound}().areas`,
    status: "done",
  };
}

export const homeAreas: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-home-areas", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const access of areasRead(file)) {
        const edit = areasEdit(access, hoister);
        if (edit) plan.edits.push(edit);
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "state");
      return plan;
    });
  },
};

const CONNECTION_READS: Readonly<Record<string, (home: string) => string>> = {
  status: (home) => `${home}().connection`,
  isConnected: (home) => `${home}().connection === "connected"`,
};

function connectionReceiver(
  call: CallExpression,
  hooks: readonly CallExpression[],
  bound: ReadonlyMap<string, VariableDeclaration>,
): { receiver: Node; read: (home: string) => string } | undefined {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee) || call.getArguments().length) return undefined;
  const read = CONNECTION_READS[callee.getName()];
  const receiver = callee.getExpression();
  const viaHook = Node.isCallExpression(receiver) && hooks.includes(receiver);
  const viaName = Node.isIdentifier(receiver) && bound.has(receiver.getText());
  if (!read || !(viaHook || viaName)) return undefined;
  return { receiver, read };
}

function dropSpentConnections(
  file: SourceFile,
  bound: ReadonlyMap<string, VariableDeclaration>,
  replaced: ReadonlyMap<string, number>,
  plan: Plan,
): void {
  for (const [name, decl] of bound) {
    const reads = file
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => id.getText() === name && id !== decl.getNameNode());
    if (!reads.length || reads.length !== (replaced.get(name) ?? 0)) continue;
    const statement = decl.getFirstAncestorByKind(SyntaxKind.VariableStatement);
    if (statement?.getDeclarations().length === 1) {
      const { start, end } = lineRange(statement);
      plan.edits.push({ start, end, text: "" });
    }
  }
}

export const homeConnection: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-home-connection", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const hooks = importedCalls(file, DATA_MODULES, "useConnection");
      const bound = new Map<string, VariableDeclaration>();
      for (const call of hooks) {
        const decl = call.getParent();
        if (Node.isVariableDeclaration(decl) && Node.isIdentifier(decl.getNameNode())) {
          bound.set(decl.getName(), decl);
        }
      }
      const replaced = new Map<string, number>();
      for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const found = connectionReceiver(call, hooks, bound);
        if (!found) continue;
        const home = hoister.bind(call, HOME);
        if (home === undefined) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: wrapped(call, found.read(home)),
          status: "done",
        });
        if (Node.isIdentifier(found.receiver)) {
          const name = found.receiver.getText();
          replaced.set(name, (replaced.get(name) ?? 0) + 1);
        }
      }
      dropSpentConnections(file, bound, replaced, plan);
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "useConnection");
      return plan;
    });
  },
};
