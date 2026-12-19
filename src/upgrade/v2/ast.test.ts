import { expect, test } from "bun:test";
import { Project } from "ts-morph";
import { addImport, dropImport, importedAs, typeNameIs } from "./ast";

function parse(text: string) {
  return new Project({ useInMemoryFileSystem: true }).createSourceFile("a.ts", text);
}

test("importedAs returns local names, aliases included", () => {
  const file = parse('import { a as b, c } from "m";\nimport { a } from "m";');
  expect(importedAs(file, "m", "a")).toEqual(["b", "a"]);
  expect(importedAs(file, "m", "z")).toEqual([]);
  expect(importedAs(file, "other", "a")).toEqual([]);
});

test("dropImport removes the name and an emptied declaration", () => {
  const file = parse('import { a, b } from "m";\nimport { c } from "n";');
  dropImport(file, "m", "a");
  dropImport(file, "n", "c");
  expect(file.getImportDeclarations().map((d) => d.getText())).toEqual(['import { b } from "m";']);
});

test("addImport joins an existing declaration, adds a type name once, or inserts one", () => {
  const file = parse('import { a } from "m";\nconst x = 1;');
  addImport(file, "m", "a");
  addImport(file, "m", "T", true);
  addImport(file, "n", "q");
  expect(file.getImportDeclarations().map((d) => d.getText())).toEqual([
    'import { a, type T } from "m";',
    'import { q } from "n";',
  ]);
  expect(file.getStatements()).toHaveLength(3);
});

test("typeNameIs reads the checker's type text", () => {
  const file = parse(
    "type Accessor<T> = () => T;\ndeclare const a: Accessor<boolean>;\ndeclare const b: boolean;",
  );
  const [a, b] = ["a", "b"].map((name) => {
    const decl = file.getVariableDeclarationOrThrow(name);
    return decl.getNameNode();
  });
  expect(typeNameIs(a, ["Accessor"])).toBe(true);
  expect(typeNameIs(a, ["Setter"])).toBe(false);
  expect(typeNameIs(b, ["boolean"])).toBe(true);
});
