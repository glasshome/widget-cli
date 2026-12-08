import {
  type CallExpression,
  type Identifier,
  type Node,
  Node as Ast,
  type SourceFile,
  type VariableDeclaration,
} from "ts-morph";
import { localReferences } from "./ast";
import { importedCalls, localsOf, SDK } from "./sdk-kit";
import { unwrapParens } from "./widget-kit";

export interface DebugMemo {
  build: CallExpression;
  guarded: boolean;
}

function returnsNothing(statement: Node): boolean {
  if (Ast.isBlock(statement)) {
    const [only, ...rest] = statement.getStatements();
    return only !== undefined && rest.length === 0 && returnsNothing(only);
  }
  if (!Ast.isReturnStatement(statement)) return false;
  const value = statement.getExpression();
  return value === undefined || value.getText() === "undefined";
}

function readsAlias(alias: Identifier, within: Node | undefined): boolean {
  return (
    within !== undefined &&
    localReferences(alias).some(
      (ref) =>
        ref !== alias && ref.getStart() >= within.getStart() && ref.getEnd() <= within.getEnd(),
    )
  );
}

function blockBuild(body: Node, builders: readonly CallExpression[]): DebugMemo | undefined {
  if (!Ast.isBlock(body)) return undefined;
  const statements = body.getStatements();
  const last = statements.at(-1);
  const build = last && Ast.isReturnStatement(last) ? last.getExpression() : undefined;
  if (!build || !Ast.isCallExpression(build) || !builders.includes(build)) return undefined;
  const head = statements.slice(0, -1);
  const alias = head.find(Ast.isVariableStatement);
  const guard = head.find(Ast.isIfStatement);
  const names = alias?.getDeclarations().map((d) => d.getNameNode()) ?? [];
  const known = head.every((s) => s === alias || s === guard);
  const plainAlias =
    names.length === (alias ? 1 : 0) && names.every((n): n is Identifier => Ast.isIdentifier(n));
  const guardOk = !guard || (!guard.getElseStatement() && returnsNothing(guard.getThenStatement()));
  const extras = build.getArguments()[2];
  const free = !names.some((n) => Ast.isIdentifier(n) && readsAlias(n, extras));
  if (!known || head.length > 2 || !plainAlias || !guardOk || !free) return undefined;
  return { build, guarded: guard !== undefined };
}

export function debugMemoOf(file: SourceFile, decl: VariableDeclaration): DebugMemo | undefined {
  const init = decl.getInitializer();
  const memos = localsOf(file, ["solid-js"], "createMemo");
  if (!init || !Ast.isCallExpression(init) || !memos.includes(init.getExpression().getText()))
    return undefined;
  const arrow = init.getArguments()[0];
  if (!arrow || !Ast.isArrowFunction(arrow)) return undefined;
  const builders = importedCalls(file, [SDK], "buildDebugData");
  const body = unwrapParens(arrow.getBody());
  if (Ast.isCallExpression(body) && builders.includes(body)) return { build: body, guarded: false };
  return blockBuild(arrow.getBody(), builders);
}
