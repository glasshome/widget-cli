import {
  type BindingElement,
  type CallExpression,
  type JsxAttribute,
  Node,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
} from "ts-morph";
import { localReferences } from "./ast";
import {
  baseName,
  chooseName,
  commandHoist,
  isCall,
  kindOfTarget,
  rowFor,
  runArgument,
  scopeNames,
  targetOk,
} from "./command-kit";
import { emptyPlan } from "./dialog-kit";
import type { RuleImpl } from "./engine";
import { attrRange, openingOf, tagText } from "./jsx-tools";
import {
  DATA_MODULES,
  Hoister,
  importedCalls,
  scopeFunction,
  type ScopeFunction,
  SDK,
} from "./sdk-kit";
import { SERVICE_COMMANDS, type ServiceCommand } from "./service-commands";
import { lineRange } from "./sdk-syntax";
import { type Edit, type Plan, rewriteFile } from "./solid-edit";
import { ruleWhy } from "./solid-kit";
import { unwrapParens } from "./widget-kit";

const UNSAFE =
  "This call matches a command, but its target is read inside the handler. Hoist useEntityCommand(target, command) into the component body and call run.";
const HOOKS = ["useWidgetContext", "useService", "useWidget"] as const;
const MODULES = [SDK, ...DATA_MODULES];

interface Binding {
  decl: VariableDeclaration;
  element?: BindingElement;
}

interface Found {
  call: CallExpression;
  binding?: Binding;
}

function hookDeclarations(file: SourceFile): VariableDeclaration[] {
  const hooks = HOOKS.flatMap((name) => importedCalls(file, MODULES, name));
  return hooks.flatMap((hook) => {
    const decl = hook.getParent();
    return Node.isVariableDeclaration(decl) ? [decl] : [];
  });
}

function methodCall(
  call: CallExpression,
  callee: Node,
  decls: readonly VariableDeclaration[],
  hooks: readonly CallExpression[],
): Found | undefined {
  if (!Node.isPropertyAccessExpression(callee)) return undefined;
  const receiver = callee.getExpression();
  if (isCall(receiver) && hooks.includes(receiver)) return { call };
  if (!Node.isIdentifier(receiver)) return undefined;
  const decl = decls.find((d) => d.getName() === receiver.getText());
  return decl ? { call, binding: { decl } } : undefined;
}

function destructuredCalls(call: CallExpression, decls: readonly VariableDeclaration[]): Found[] {
  return decls.flatMap((decl) => {
    const pattern = decl.getNameNode();
    const element = Node.isObjectBindingPattern(pattern)
      ? pattern.getElements().find((el) => el.getNameNode().getText() === "callService")
      : undefined;
    return element ? [{ call, binding: { decl, element } }] : [];
  });
}

function serviceCalls(file: SourceFile): Found[] {
  const decls = hookDeclarations(file);
  const hooks = HOOKS.flatMap((name) => importedCalls(file, MODULES, name));
  return file.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((call) => {
    const callee = call.getExpression();
    if (Node.isPropertyAccessExpression(callee) && callee.getName() === "callService") {
      return methodCall(call, callee, decls, hooks) ?? [];
    }
    if (Node.isIdentifier(callee) && callee.getText() === "callService") {
      return destructuredCalls(call, decls);
    }
    return [];
  });
}

interface Matched {
  name: string;
  command: string;
  argument: string;
  target: Node;
}

function entityTarget(call: CallExpression): Node | undefined {
  const arg = unwrapParens(call.getArguments()[3]);
  if (!arg || !Node.isObjectLiteralExpression(arg) || arg.getProperties().length !== 1)
    return undefined;
  const [prop] = arg.getProperties();
  return prop && Node.isPropertyAssignment(prop) && prop.getName() === "entity_id"
    ? prop.getInitializer()
    : undefined;
}

function literalPair(call: CallExpression): string | undefined {
  const [domain, service] = call.getArguments();
  return domain && service && Node.isStringLiteral(domain) && Node.isStringLiteral(service)
    ? `${domain.getLiteralText()}.${service.getLiteralText()}`
    : undefined;
}

interface Prepared {
  match: NonNullable<ReturnType<typeof rowFor>>;
  target: Node;
  scope: ScopeFunction;
}

function prepare(call: CallExpression): Prepared | "unsafe" | undefined {
  const pair = literalPair(call);
  const match = pair ? rowFor(pair, call.getArguments()[2]) : undefined;
  if (!match) return undefined;
  const scope = scopeFunction(call);
  const target = entityTarget(call);
  if (!scope || !target || !targetOk(target, scope)) return "unsafe";
  return { match, target, scope };
}

class Bound {
  private readonly hoister: Hoister;
  private readonly claimed = new Map<ScopeFunction, Set<string>>();

  constructor(
    private readonly file: SourceFile,
    imports: ConstructorParameters<typeof Hoister>[1],
  ) {
    this.hoister = new Hoister(file, imports);
  }

  bind(site: Node, prepared: Prepared): Matched | undefined {
    const { match, target, scope } = prepared;
    const claimed = this.claimed.get(scope) ?? new Set<string>();
    this.claimed.set(scope, claimed);
    const names = scopeNames(scope, this.file, claimed);
    const name = chooseName(baseName(target), match.row.command, names);
    const bound = this.hoister.bind(site, commandHoist(target, match.row.command, name));
    if (bound === undefined) return undefined;
    claimed.add(bound);
    return {
      name: bound,
      command: match.row.command,
      argument: runArgument(match.row, match.keys, bound),
      target,
    };
  }

  edits(): Edit[] {
    return this.hoister.edits();
  }
}

function dropIfSpent(
  binding: Binding,
  replaced: readonly CallExpression[],
  plan: Plan,
  prune: (name: string) => void,
): void {
  const { decl, element } = binding;
  const statement = decl.getVariableStatement();
  const name = element ? element.getNameNode() : decl.getNameNode();
  if (!statement || !Node.isIdentifier(name)) return;
  const refs = localReferences(name).filter((ref) => ref !== name);
  const spent = refs.every((ref) =>
    replaced.some((c) => c.containsRange(ref.getStart(), ref.getEnd())),
  );
  if (!spent) return;
  const pattern = decl.getNameNode();
  if (element && Node.isObjectBindingPattern(pattern) && pattern.getElements().length > 1) {
    const kept = pattern.getElements().filter((el) => el !== element);
    plan.edits.push({
      start: pattern.getStart(),
      end: pattern.getEnd(),
      text: `{ ${kept.map((el) => el.getText()).join(", ")} }`,
    });
  } else if (statement.getDeclarations().length === 1) {
    plan.edits.push({ ...lineRange(statement), text: "" });
    for (const hook of HOOKS) prune(hook);
  }
}

export const commandRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-command", (_f, imports) => {
      const plan = emptyPlan();
      const why = ruleWhy("C-command");
      const bound = new Bound(file, imports);
      const swaps = new Map<Binding["decl"], { binding: Binding; calls: CallExpression[] }>();
      for (const { call, binding } of serviceCalls(file)) {
        const prepared = prepare(call);
        if (!prepared) continue;
        const made = prepared === "unsafe" ? undefined : bound.bind(call, prepared);
        if (!made) {
          plan.held.push({ start: call.getStart(), status: "fix", message: UNSAFE });
          continue;
        }
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: `${made.name}.run(${made.argument})`,
          status: "check",
          message: why,
        });
        if (binding) {
          const key = binding.element ?? binding.decl;
          const entry = swaps.get(key as VariableDeclaration) ?? { binding, calls: [] };
          entry.calls.push(call);
          swaps.set(key as VariableDeclaration, entry);
        }
      }
      plan.edits.push(...bound.edits());
      const prune = (name: string) => imports.prune(MODULES, name);
      for (const { binding, calls } of swaps.values()) dropIfSpent(binding, calls, plan, prune);
      return plan;
    });
  },
};

const SHORTCUTS: Record<string, "on" | "off" | "toggle"> = {
  useTurnOn: "on",
  turnOn: "on",
  useTurnOff: "off",
  turnOff: "off",
  useToggle: "toggle",
  toggle: "toggle",
};

const SHORTCUT_RUN: Record<"on" | "off" | "toggle", string> = {
  on: "run(true)",
  off: "run(false)",
  toggle: "run(!entity.value())",
};

function shortcutWhy(action: "on" | "off" | "toggle", row: ServiceCommand | undefined): string {
  if (!row) {
    return `The entity id is read inside the handler. Hoist useEntityCommand(target, command) into the component body, with the command its kind takes: power for a light or switch, press for a scene or script. Then call ${SHORTCUT_RUN[action]}, or run() for press.`;
  }
  const run = row.value === undefined && !row.toggle ? "run()" : SHORTCUT_RUN[action];
  return `The entity id is read inside the handler. Hoist useEntityCommand(target, "${row.command}") into the component body and call ${run}.`;
}

type Action = "on" | "off" | "toggle";

interface Site {
  call: CallExpression;
  action: Action;
  binding?: Binding;
}

function considered(callee: Node, action: Action | undefined, site: Binding | undefined): Site[] {
  if (!action) return [];
  const parent = callee.getParent();
  if (!isCall(parent) || parent.getExpression() !== callee) return [];
  return [{ call: parent, action, ...(site ? { binding: site } : {}) }];
}

function hookSites(file: SourceFile): Site[] {
  const hookCalls = ["useTurnOn", "useTurnOff", "useToggle"].flatMap((hook) =>
    importedCalls(file, MODULES, hook).map((call) => ({ call, action: SHORTCUTS[hook] })),
  );
  return hookCalls.flatMap(({ call, action }) => {
    const decl = call.getParent();
    if (!Node.isVariableDeclaration(decl) || !Node.isIdentifier(decl.getNameNode())) {
      return considered(call, action, undefined);
    }
    const name = decl.getNameNode();
    return localReferences(name as never)
      .filter((ref) => ref !== name)
      .flatMap((ref) => considered(ref, action, { decl }));
  });
}

function destructuredSites(decl: VariableDeclaration): Site[] {
  const pattern = decl.getNameNode();
  if (!Node.isObjectBindingPattern(pattern)) return [];
  return pattern.getElements().flatMap((element) => {
    const key = element.getPropertyNameNode()?.getText() ?? element.getNameNode().getText();
    const local = element.getNameNode();
    if (!SHORTCUTS[key] || !Node.isIdentifier(local)) return [];
    return localReferences(local)
      .filter((ref) => ref !== local)
      .flatMap((ref) => considered(ref, SHORTCUTS[key], { decl, element }));
  });
}

function serviceSites(file: SourceFile): Site[] {
  return importedCalls(file, MODULES, "useService").flatMap((service) => {
    const access = service.getParent();
    const viaAccess = Node.isPropertyAccessExpression(access)
      ? considered(access, SHORTCUTS[access.getName()], undefined)
      : [];
    return Node.isVariableDeclaration(access)
      ? [...viaAccess, ...destructuredSites(access)]
      : viaAccess;
  });
}

function shortcutRow(file: SourceFile, site: Site): ServiceCommand | undefined {
  const arg = site.call.getArguments()[0];
  const kind = arg ? kindOfTarget(file, arg) : undefined;
  const service = site.action === "on" ? "turn_on" : site.action === "off" ? "turn_off" : "toggle";
  return kind
    ? SERVICE_COMMANDS[`${kind}.${service}`]?.find((r) => r.data === undefined)
    : undefined;
}

function shortcutEdit(file: SourceFile, site: Site, bound: Bound): Edit | string {
  const { call, action } = site;
  const arg = call.getArguments()[0];
  const scope = scopeFunction(call);
  const found = shortcutRow(file, site);
  const held = shortcutWhy(action, found);
  if (!arg || !scope || call.getArguments().length !== 1 || !targetOk(arg, scope)) return held;
  if (!found) return held;
  const row = { row: found, keys: new Map<string, Node>() };
  const made = bound.bind(call, { match: row, target: arg, scope });
  if (!made) return held;
  return {
    start: call.getStart(),
    end: call.getEnd(),
    text: `${made.name}.run(${made.argument})`,
    status: "done",
  };
}

export const serviceShortcuts: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-service-shortcuts", (_f, imports) => {
      const plan = emptyPlan();
      const bound = new Bound(file, imports);
      const spent = new Map<Node, { binding: Binding; calls: CallExpression[] }>();
      for (const site of [...hookSites(file), ...serviceSites(file)]) {
        const made = shortcutEdit(file, site, bound);
        if (typeof made === "string") {
          plan.held.push({ start: site.call.getStart(), status: "fix", message: made });
          continue;
        }
        plan.edits.push(made);
        if (!site.binding) continue;
        const key = site.binding.element ?? site.binding.decl;
        const entry = spent.get(key) ?? { binding: site.binding, calls: [] };
        entry.calls.push(site.call);
        spent.set(key, entry);
      }
      plan.edits.push(...bound.edits());
      const prune = () => {
        for (const hook of ["useTurnOn", "useTurnOff", "useToggle", "useService"])
          imports.prune(MODULES, hook);
      };
      for (const { binding, calls } of spent.values()) dropIfSpent(binding, calls, plan, prune);
      return plan;
    });
  },
};

export const commandOptions: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-entity-command-options", () => {
      const plan = emptyPlan();
      for (const call of importedCalls(file, [SDK], "useEntityCommand")) {
        if (call.getArguments().length !== 2) {
          plan.held.push({
            start: call.getStart(),
            status: "fix",
            message: ruleWhy("C-entity-command-options"),
          });
        }
      }
      return plan;
    });
  },
};

const HAS = "Read go.done(key) from the press command, which says an entity's press went through.";

type PlanImports = Parameters<Parameters<typeof rewriteFile>[3]>[1];

function rewriteCommands(
  file: SourceFile,
  name: string,
  refs: readonly Node[],
  plan: Plan,
  imports: PlanImports,
): Node[] {
  const left: Node[] = [];
  for (const command of importedCalls(file, [SDK], "useEntityCommand")) {
    const rewritten = confirmed(command, name);
    if (!rewritten) continue;
    plan.edits.push({
      start: command.getStart(),
      end: command.getEnd(),
      text: rewritten.text,
      status: "done",
    });
    const binding = serviceCalls(file).find((f) => f.call === rewritten.inner)?.binding;
    if (binding) {
      dropIfSpent(binding, [rewritten.inner], plan, (hook) => imports.prune(MODULES, hook));
    }
    left.push(...refs.filter((ref) => command.containsRange(ref.getStart(), ref.getEnd())));
  }
  return left;
}

function dropDoneAttrs(refs: readonly Node[], left: Node[], plan: Plan): void {
  for (const ref of refs) {
    const access = ref.getParent();
    if (left.includes(ref)) continue;
    const attrHolder = access?.getParent()?.getParent()?.getParent();
    if (
      Node.isPropertyAccessExpression(access) &&
      access.getName() === "done" &&
      Node.isJsxAttribute(attrHolder as Node) &&
      (attrHolder as JsxAttribute).getNameNode().getText() === "confirmed"
    ) {
      plan.edits.push({ ...attrRange(attrHolder as JsxAttribute), text: "", status: "done" });
      left.push(ref);
    }
  }
}

function dropPlainConfirm(file: SourceFile, plan: Plan): void {
  for (const el of [
    ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
    ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
  ]) {
    if (!/\.Action$/.test(tagText(el))) continue;
    const attr = openingOf(el)
      .getAttributes()
      .find((a) => Node.isJsxAttribute(a) && a.getNameNode().getText() === "confirm");
    if (
      attr &&
      Node.isJsxAttribute(attr) &&
      (!attr.getInitializer() || attr.getInitializer()?.getText() === "{true}")
    ) {
      plan.edits.push({ ...attrRange(attr), text: "", status: "done" });
    }
  }
}

function confirmHook(file: SourceFile, hook: CallExpression, plan: Plan, imports: PlanImports) {
  const decl = hook.getParent();
  const statement = Node.isVariableDeclaration(decl) ? decl.getVariableStatement() : undefined;
  const name = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
  if (!statement || !name || !Node.isIdentifier(name) || statement.getDeclarations().length !== 1)
    return;
  const refs = localReferences(name).filter((ref) => ref !== name);
  const left = rewriteCommands(file, name.getText(), refs, plan, imports);
  dropDoneAttrs(refs, left, plan);
  dropPlainConfirm(file, plan);
  const remaining = refs.filter((ref) => !left.includes(ref));
  for (const ref of remaining) {
    plan.held.push({
      start: ref.getParent()?.getStart() ?? ref.getStart(),
      status: "fix",
      message: HAS,
    });
  }
  if (!remaining.length) {
    plan.edits.push({ ...lineRange(statement), text: "" });
    imports.prune([SDK], "useConfirm");
  }
}

export const confirmRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-confirm", (_f, imports) => {
      const plan = emptyPlan();
      for (const hook of importedCalls(file, [SDK], "useConfirm")) {
        confirmHook(file, hook, plan, imports);
      }
      return plan;
    });
  },
};

function sendRun(command: CallExpression, confirm: string): CallExpression | undefined {
  const arg = unwrapParens(command.getArguments()[0]);
  if (!arg || !Node.isObjectLiteralExpression(arg) || arg.getProperties().length !== 1)
    return undefined;
  const [send] = arg.getProperties();
  const fn =
    send && Node.isPropertyAssignment(send) && send.getName() === "send"
      ? send.getInitializer()
      : undefined;
  const body = fn && Node.isArrowFunction(fn) ? unwrapParens(fn.getBody()) : undefined;
  if (!body || !isCall(body)) return undefined;
  const callee = body.getExpression();
  const runs =
    Node.isPropertyAccessExpression(callee) &&
    callee.getName() === "run" &&
    callee.getExpression().getText() === confirm;
  return runs ? body : undefined;
}

function confirmed(
  command: CallExpression,
  confirm: string,
): { text: string; inner: CallExpression } | undefined {
  const body = sendRun(command, confirm);
  if (!body) return undefined;
  const inner = unwrapParens(body.getArguments()[0]);
  const call = inner && Node.isArrowFunction(inner) ? unwrapParens(inner.getBody()) : undefined;
  if (!call || !isCall(call)) return undefined;
  const prepared = prepare(call);
  if (!prepared || prepared === "unsafe") return undefined;
  const { row } = prepared.match;
  if (row.value !== undefined || row.data !== undefined || row.toggle) return undefined;
  return {
    text: `useEntityCommand(() => ${prepared.target.getText()}, "${row.command}")`,
    inner: call,
  };
}
