import {
  type Identifier,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";
import type { RuleId } from "../rules";
import type { RuleContext, RuleHit } from "./engine";
import { boundToImport, importedCalls, isReference, localsOf, SDK } from "./sdk-kit";
import { type Plan, rewriteFile } from "./solid-edit";

export function importedReads(
  file: SourceFile,
  modules: readonly string[],
  name: string,
): Identifier[] {
  const locals = localsOf(file, modules, name);
  if (!locals.length) return [];
  return file
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter(
      (id) =>
        locals.includes(id.getText()) &&
        !id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) &&
        isReference(id) &&
        boundToImport(id),
    );
}

export function removeProperty(
  object: ObjectLiteralExpression,
  property: Node,
): { start: number; end: number } {
  const props = object.getProperties();
  const at = props.indexOf(property as never);
  const next = props[at + 1];
  if (next) return { start: property.getStart(), end: next.getStart() };
  const prev = props[at - 1];
  if (prev) return { start: prev.getEnd(), end: property.getEnd() };
  return { start: property.getStart(), end: property.getEnd() };
}

export function defineWidgetObjects(file: SourceFile): ObjectLiteralExpression[] {
  return importedCalls(file, [SDK], "defineWidget").flatMap((call) => {
    const arg = call.getArguments()[0];
    return arg && Node.isObjectLiteralExpression(arg) ? [arg] : [];
  });
}

export function propertyNamed(object: ObjectLiteralExpression, name: string): Node | undefined {
  return object
    .getProperties()
    .find(
      (p) =>
        (Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p)) &&
        p.getName().replace(/^["']|["']$/g, "") === name,
    );
}

export function manifestObjects(file: SourceFile): ObjectLiteralExpression[] {
  return defineWidgetObjects(file).flatMap((object) => {
    const prop = propertyNamed(object, "manifest");
    if (!prop) return [];
    const value = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
    if (value && Node.isObjectLiteralExpression(value)) return [value];
    const name = Node.isShorthandPropertyAssignment(prop)
      ? prop.getName()
      : value && Node.isIdentifier(value)
        ? value.getText()
        : undefined;
    const decl = name ? file.getVariableDeclaration(name)?.getInitializer() : undefined;
    return decl && Node.isObjectLiteralExpression(decl) ? [decl] : [];
  });
}

export function renameImported(
  ctx: RuleContext,
  file: SourceFile,
  rule: RuleId,
  move: { from: string; to: string; modules: readonly string[] },
): RuleHit[] {
  return rewriteFile(ctx, file, rule, () => {
    const plan: Plan = { edits: [], held: [] };
    const specs = file
      .getImportDeclarations()
      .filter((d) => move.modules.includes(d.getModuleSpecifierValue()))
      .flatMap((d) => d.getNamedImports())
      .filter((spec) => spec.getName() === move.from);
    for (const spec of specs) {
      const alias = spec.getAliasNode();
      const taken = file.getLocal(move.to);
      if (!alias && taken && taken !== file.getLocal(move.from)) {
        plan.held.push({
          start: spec.getStart(),
          status: "fix",
          message: `${move.to} is already a name here. Rename ${move.from} by hand.`,
        });
        continue;
      }
      const nameNode = spec.getNameNode();
      plan.edits.push({
        start: nameNode.getStart(),
        end: nameNode.getEnd(),
        text: move.to,
        status: "done",
      });
      if (alias) continue;
      for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
        if (id.getText() !== move.from || id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)) {
          continue;
        }
        if (!isReference(id)) continue;
        plan.edits.push({ start: id.getStart(), end: id.getEnd(), text: move.to });
      }
    }
    return plan;
  });
}
