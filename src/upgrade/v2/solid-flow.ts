import {
  type Identifier,
  type JsxElement,
  type JsxSelfClosingElement,
  Node,
  type ParameterDeclaration,
  SyntaxKind,
  type VariableStatement,
} from "ts-morph";
import { localReferences } from "./ast";
import type { RuleImpl } from "./engine";
import { type Edit, type Held, type Plan, renameTags, rewriteFile } from "./solid-edit";
import {
  CORE,
  callsOf,
  hasComment,
  indentOf,
  isFunctionNode,
  jsxElementsOf,
  localNames,
  ruleWhy,
  WEB,
} from "./solid-kit";

const COLLISION = (name: string) => `${name} is already a name here. Rewrite this by hand.`;

function openingOf(element: JsxElement | JsxSelfClosingElement) {
  return Node.isJsxElement(element) ? element.getOpeningElement() : element;
}

function attributeNamed(element: JsxElement | JsxSelfClosingElement, name: string) {
  return openingOf(element)
    .getAttributes()
    .find((attr) => Node.isJsxAttribute(attr) && attr.getNameNode().getText() === name);
}

export const indexRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-index", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const element of jsxElementsOf(file, localNames(file, [CORE], "Index"))) {
        const opening = openingOf(element);
        const attrs = opening.getAttributes();
        const unsafe = attrs.some(
          (a) => Node.isJsxSpreadAttribute(a) || a.getText().startsWith("keyed"),
        );
        const local = unsafe ? undefined : imports.local("For", [CORE, WEB], CORE);
        if (local === undefined) {
          plan.held.push({
            start: opening.getTagNameNode().getStart(),
            status: "fix",
            message: unsafe
              ? "Index with spread props or a keyed prop of its own is left as written. Write <For keyed={false}> by hand."
              : COLLISION("For"),
          });
          continue;
        }
        const after = attrs.at(-1)?.getEnd() ?? opening.getTagNameNode().getEnd();
        plan.edits.push(...renameTags(element, local, "done"), {
          start: after,
          end: after,
          text: " keyed={false}",
        });
        imports.prune([CORE], "Index");
      }
      return plan;
    });
  },
};

export const indexArrayRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-index-array", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [CORE], "indexArray"))) {
        const args = call.getArguments();
        const callee = call.getExpression();
        const local = args.length === 2 ? imports.local("mapArray", [CORE], CORE) : undefined;
        const last = args.at(-1);
        if (local === undefined || !last) {
          plan.held.push({
            start: call.getStart(),
            status: "fix",
            message:
              args.length === 2
                ? COLLISION("mapArray")
                : "Write mapArray(list, fn, { keyed: false }) by hand.",
          });
          continue;
        }
        plan.edits.push(
          {
            start: callee.getStart(),
            end: callee.getEnd(),
            text: local,
            status: "check",
            message: ruleWhy("S2-index-array"),
          },
          { start: last.getEnd(), end: last.getEnd(), text: ", { keyed: false }" },
        );
        imports.prune([CORE], "indexArray");
      }
      return plan;
    });
  },
};

const SPLIT_HELD =
  "splitProps is gone. Read the named props from props and take the rest with omit.";

interface SplitShape {
  source: Identifier;
  groups: string[][];
  names: Identifier[];
}

function splitShape(
  statement: VariableStatement,
  locals: readonly string[],
): SplitShape | undefined {
  const decls = statement.getDeclarations();
  const decl = decls[0];
  if (decls.length !== 1 || !decl) return undefined;
  const init = decl.getInitializer();
  const pattern = decl.getNameNode();
  if (!init || !Node.isCallExpression(init) || !Node.isArrayBindingPattern(pattern))
    return undefined;
  const callee = init.getExpression();
  if (!Node.isIdentifier(callee) || !locals.includes(callee.getText())) return undefined;
  const [source, ...groupArgs] = init.getArguments();
  if (!source || !Node.isIdentifier(source) || !groupArgs.length) return undefined;
  const groups: string[][] = [];
  for (const arg of groupArgs) {
    if (!Node.isArrayLiteralExpression(arg)) return undefined;
    const names = arg.getElements().map((el) => (Node.isStringLiteral(el) ? el.getText() : ""));
    if (names.some((n) => !n)) return undefined;
    groups.push(names);
  }
  const elements = pattern.getElements();
  const names: Identifier[] = [];
  for (const el of elements) {
    if (!Node.isBindingElement(el) || el.getDotDotDotToken() || el.getInitializer())
      return undefined;
    const name = el.getNameNode();
    if (!Node.isIdentifier(name)) return undefined;
    names.push(name);
  }
  if (names.length !== groups.length + 1 || hasComment(statement)) return undefined;
  return { source, groups, names };
}

const unquoted = (literal: string) => literal.slice(1, -1);

function getterObject(names: readonly string[], source: string): string {
  const members = names.map((lit) => {
    const key = unquoted(lit);
    const plain = /^[A-Za-z_$][\w$]*$/.test(key);
    return `get ${plain ? key : lit}() { return ${source}${plain ? `.${key}` : `[${lit}]`}; }`;
  });
  return `{ ${members.join(", ")} }`;
}

export const splitPropsRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-split-props", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const locals = localNames(file, [CORE], "splitProps");
      for (const statement of file.getDescendantsOfKind(SyntaxKind.VariableStatement)) {
        const init = statement.getDeclarations()[0]?.getInitializer();
        const isSplit =
          init !== undefined &&
          Node.isCallExpression(init) &&
          locals.includes(init.getExpression().getText());
        if (!isSplit) continue;
        const shape = splitShape(statement, locals);
        const omit = shape ? imports.local("omit", [CORE], CORE) : undefined;
        if (!shape || omit === undefined) {
          plan.held.push({
            start: statement.getStart(),
            status: "fix",
            message: shape ? COLLISION("omit") : SPLIT_HELD,
          });
          continue;
        }
        const source = shape.source.getText();
        const kind = statement.getDeclarationKind();
        const rest = shape.names.at(-1);
        const flat = shape.groups.flat();
        const lines = [
          `${kind} ${rest?.getText() ?? "rest"} = ${omit}(${source}, ${flat.join(", ")});`,
        ];
        const whole: string[] = [];
        const reads: Edit[] = [];
        shape.groups.forEach((group, index) => {
          const local = shape.names[index];
          if (!local) return;
          const keys = new Set(group.map(unquoted));
          let all = true;
          for (const ref of localReferences(local)) {
            const parent = ref.getParent();
            const member =
              Node.isPropertyAccessExpression(parent) && parent.getExpression() === ref
                ? parent.getName()
                : Node.isElementAccessExpression(parent) &&
                    parent.getExpression() === ref &&
                    Node.isStringLiteral(parent.getArgumentExpression())
                  ? (parent.getArgumentExpression()?.getText().slice(1, -1) ?? "")
                  : undefined;
            if (member !== undefined && keys.has(member)) {
              reads.push({ start: ref.getStart(), end: ref.getEnd(), text: source });
            } else {
              all = false;
            }
          }
          if (!all) {
            whole.push(local.getText());
            lines.push(`${kind} ${local.getText()} = ${getterObject(group, source)};`);
          }
        });
        const indent = indentOf(statement);
        plan.edits.push({
          start: statement.getStart(),
          end: statement.getEnd(),
          text: lines.join(`\n${indent}`),
          status: whole.length ? "check" : "done",
          ...(whole.length
            ? {
                message: `${whole.join(", ")} passed whole becomes an object of getters. Read the props from ${source} where you can.`,
              }
            : {}),
        });
        plan.edits.push(...reads);
        imports.prune([CORE], "splitProps");
      }
      return plan;
    });
  },
};

export const mergePropsRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-merge-props", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const call of callsOf(file, localNames(file, [CORE], "mergeProps"))) {
        const callee = call.getExpression();
        const local = imports.local("merge", [CORE], CORE);
        if (local === undefined) {
          plan.held.push({ start: call.getStart(), status: "fix", message: COLLISION("merge") });
          continue;
        }
        const plain = call.getArguments().every(
          (arg) =>
            Node.isObjectLiteralExpression(arg) &&
            arg.getProperties().every((p) => {
              const init = Node.isPropertyAssignment(p) ? p.getInitializer() : undefined;
              return (
                init !== undefined &&
                (Node.isStringLiteral(init) ||
                  Node.isNumericLiteral(init) ||
                  Node.isTrueLiteral(init) ||
                  Node.isFalseLiteral(init))
              );
            }),
        );
        plan.edits.push({
          start: callee.getStart(),
          end: callee.getEnd(),
          text: local,
          status: plain ? "done" : "check",
          ...(plain ? {} : { message: ruleWhy("S2-merge-props") }),
        });
        imports.prune([CORE], "mergeProps");
      }
      return plan;
    });
  },
};

function importedElsewhere(receiver: Node): boolean {
  const root = Node.isIdentifier(receiver) ? receiver : undefined;
  return (root?.getSymbol()?.getDeclarations() ?? []).some((decl) => {
    if (Node.isNamespaceImport(decl)) return true;
    const module = Node.isImportSpecifier(decl)
      ? decl.getImportDeclaration().getModuleSpecifierValue()
      : undefined;
    return module !== undefined && !module.startsWith(".");
  });
}

export const providerRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-provider", () => {
      const plan: Plan = { edits: [], held: [] };
      const elements = [
        ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
        ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
      ];
      for (const element of elements) {
        const tag = openingOf(element).getTagNameNode();
        if (!Node.isPropertyAccessExpression(tag) || tag.getName() !== "Provider") continue;
        if (importedElsewhere(tag.getExpression())) continue;
        plan.edits.push(...renameTags(element, tag.getExpression().getText(), "done"));
      }
      return plan;
    });
  },
};

export const contextDefaultRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-context-default", () => {
      const held: Held[] = callsOf(file, localNames(file, [CORE], "createContext"))
        .filter((call) => call.getArguments().length === 0)
        .map((call) => ({
          start: call.getStart(),
          status: "fix" as const,
          message: ruleWhy("S2-context-default"),
        }));
      return { edits: [], held };
    });
  },
};

function readsAsAccessor(param: ParameterDeclaration): Edit[] | undefined {
  const name = param.getNameNode();
  if (!Node.isIdentifier(name)) return undefined;
  const edits: Edit[] = [];
  for (const ref of localReferences(name)) {
    const parent = ref.getParent();
    if (Node.isShorthandPropertyAssignment(parent)) {
      edits.push({
        start: parent.getStart(),
        end: parent.getEnd(),
        text: `${ref.getText()}: ${ref.getText()}()`,
      });
    } else {
      edits.push({ start: ref.getStart(), end: ref.getEnd(), text: `${ref.getText()}()` });
    }
  }
  return edits;
}

const FALLBACK_HELD =
  "The fallback is not an inline function, so err is left as written. Read it as err() yourself.";

function fallbackEdits(element: JsxElement | JsxSelfClosingElement): Edit[] | undefined {
  const attr = attributeNamed(element, "fallback");
  if (!attr || !Node.isJsxAttribute(attr)) return [];
  const init = attr.getInitializer();
  if (!init || !Node.isJsxExpression(init)) return [];
  const expr = init.getExpression();
  if (!expr) return [];
  if (isFunctionNode(expr)) {
    const first = expr.getParameters()[0];
    return first ? readsAsAccessor(first) : [];
  }
  const inert =
    Node.isJsxElement(expr) ||
    Node.isJsxSelfClosingElement(expr) ||
    Node.isJsxFragment(expr) ||
    Node.isStringLiteral(expr);
  return inert ? [] : undefined;
}

export const errorBoundaryRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-error-boundary", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const element of jsxElementsOf(file, localNames(file, [CORE], "ErrorBoundary"))) {
        const reads = fallbackEdits(element);
        const local = reads ? imports.local("Errored", [CORE, WEB], CORE) : undefined;
        if (!reads || local === undefined) {
          plan.held.push({
            start: openingOf(element).getTagNameNode().getStart(),
            status: "fix",
            message: reads ? COLLISION("Errored") : FALLBACK_HELD,
          });
          continue;
        }
        plan.edits.push(...renameTags(element, local, "done"), ...reads);
        imports.prune([CORE], "ErrorBoundary");
      }
      return plan;
    });
  },
};

export const suspenseRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-suspense", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const kinds = [
        { from: "Suspense", to: "Loading", status: "done" as const },
        { from: "SuspenseList", to: "Reveal", status: "check" as const },
      ];
      for (const { from, to, status } of kinds) {
        for (const element of jsxElementsOf(file, localNames(file, [CORE], from))) {
          const local = imports.local(to, [CORE, WEB], CORE);
          if (local === undefined) {
            plan.held.push({
              start: openingOf(element).getTagNameNode().getStart(),
              status: "fix",
              message: COLLISION(to),
            });
            continue;
          }
          plan.edits.push(
            ...renameTags(
              element,
              local,
              status,
              status === "check" ? ruleWhy("S2-suspense") : undefined,
            ),
          );
          imports.prune([CORE], from);
        }
      }
      return plan;
    });
  },
};

export const showKeyedRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "S2-show-keyed", () => {
      const plan: Plan = { edits: [], held: [] };
      for (const element of jsxElementsOf(file, localNames(file, [CORE], "Show"))) {
        if (!Node.isJsxElement(element)) continue;
        const keyed = attributeNamed(element, "keyed");
        const init = keyed && Node.isJsxAttribute(keyed) ? keyed.getInitializer() : undefined;
        const bare =
          init === undefined ||
          (Node.isJsxExpression(init) && init.getExpression()?.getText() === "true");
        const children = element.getJsxChildren().filter((c) => c.getText().trim() !== "");
        const [child, ...more] = children;
        const fn = child && Node.isJsxExpression(child) ? child.getExpression() : undefined;
        if (!keyed || !bare || more.length || !isFunctionNode(fn)) continue;
        const param = fn.getParameters()[0];
        const reads = param ? readsAsAccessor(param) : [];
        if (!reads) continue;
        plan.edits.push(
          {
            start: keyed.getFullStart(),
            end: keyed.getEnd(),
            text: "",
            status: "check",
            message: ruleWhy("S2-show-keyed"),
          },
          ...reads,
        );
      }
      return plan;
    });
  },
};
