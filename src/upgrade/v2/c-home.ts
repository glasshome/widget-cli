import { Node, type SourceFile, SyntaxKind, type VariableDeclaration } from "ts-morph";
import type { RuleImpl } from "./engine";
import { DATA_MODULES, HOME, Hoister, importedCalls } from "./sdk-kit";
import { callRule, importedReads, lineRange, wrapped } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";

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

export const homeAreas: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-home-areas", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const access of areasRead(file)) {
        const parent = access.getParent();
        const values =
          Node.isCallExpression(parent) &&
          parent.getArguments()[0] === access &&
          parent.getArguments().length === 1 &&
          parent.getExpression().getText() === "Object.values";
        const keyed = Node.isElementAccessExpression(parent) && parent.getExpression() === access;
        const site = values ? parent : keyed ? parent : undefined;
        if (!site) continue;
        const bound = hoister.bind(site, HOME);
        if (bound === undefined) continue;
        const arg = keyed ? parent.getArgumentExpression() : undefined;
        if (keyed && !arg) continue;
        plan.edits.push({
          start: site.getStart(),
          end: site.getEnd(),
          text: keyed ? `${bound}().area(${arg?.getText()})` : `${bound}().areas`,
          status: "done",
        });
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
        const callee = call.getExpression();
        if (!Node.isPropertyAccessExpression(callee) || call.getArguments().length) continue;
        const read = CONNECTION_READS[callee.getName()];
        const receiver = callee.getExpression();
        const viaHook = Node.isCallExpression(receiver) && hooks.includes(receiver);
        const viaName = Node.isIdentifier(receiver) && bound.has(receiver.getText());
        if (!read || !(viaHook || viaName)) continue;
        const home = hoister.bind(call, HOME);
        if (home === undefined) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: wrapped(call, read(home)),
          status: "done",
        });
        if (viaName) replaced.set(receiver.getText(), (replaced.get(receiver.getText()) ?? 0) + 1);
      }
      for (const [name, decl] of bound) {
        const reads = file
          .getDescendantsOfKind(SyntaxKind.Identifier)
          .filter((id) => id.getText() === name && id !== decl.getNameNode());
        if (reads.length && reads.length === (replaced.get(name) ?? 0)) {
          const statement = decl.getFirstAncestorByKind(SyntaxKind.VariableStatement);
          if (statement?.getDeclarations().length === 1) {
            const { start, end } = lineRange(statement);
            plan.edits.push({ start, end, text: "" });
          }
        }
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "useConnection");
      return plan;
    });
  },
};
