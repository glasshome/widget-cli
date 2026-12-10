import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { exitCode } from "../cli/report";
import { runBuild } from "../build/run-build";
import { getCliVersion } from "../utils/version";
import { renderScaffold, SCAFFOLD_PINS } from "./render";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeRun(files: Record<string, string>): string {
  const runs = join(import.meta.dir, "../../test-fixtures/.runs");
  const dir = join(runs, `scaffold-${crypto.randomUUID().slice(0, 8)}`);
  made.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

const files = renderScaffold({ name: "porch", description: "The porch light." });

test("the scaffold is six files with one script and exact pins", () => {
  expect(Object.keys(files).sort()).toEqual([
    ".gitignore",
    "README.md",
    "package.json",
    "src/porch/index.tsx",
    "src/porch/locales/en.json",
    "tsconfig.json",
  ]);
  const pkg = JSON.parse(files["package.json"] ?? "");
  expect(pkg).toMatchObject({ name: "porch", private: true });
  for (const key of ["version", "files", "peerDependencies", "description"]) {
    expect(key in pkg).toBe(false);
  }
  expect(pkg.scripts).toEqual({ widget: "glasshome-widget" });
  expect(pkg.devDependencies).toEqual(SCAFFOLD_PINS);
});

test("a scope prefixes the package name", () => {
  const scoped = renderScaffold({ name: "porch", description: "The porch light.", scope: "ada" });
  expect(JSON.parse(scoped["package.json"] ?? "").name).toBe("@ada/porch");
});

test("the catalog is empty and the tsconfig extends the SDK base", () => {
  expect(JSON.parse(files["src/porch/locales/en.json"] ?? "")).toEqual({});
  expect(JSON.parse(files["tsconfig.json"] ?? "")).toEqual({
    extends: "@glasshome/widget-sdk/tsconfig",
    include: ["src"],
  });
});

test("the pins match the workspace packages", () => {
  const sdk = readJson(require.resolve("@glasshome/widget-sdk/package.json"));
  expect(SCAFFOLD_PINS["@glasshome/widget-sdk"]).toBe((sdk.version as string).replace(/-.*/, ""));
  expect(SCAFFOLD_PINS["@glasshome/widget-cli"]).toBe(getCliVersion());
});

test("the widget carries the description and its own name", () => {
  const hyphen = renderScaffold({ name: "back-door", description: 'The "back" door.' });
  const code = hyphen["src/back-door/index.tsx"] ?? "";
  expect(code).toContain('description: "The \\"back\\" door."');
  expect(code).toContain("function BackDoor(");
});

test("the rendered porch builds clean", async () => {
  const dir = writeRun(files);
  const result = await runBuild(dir);
  expect(result.refusal).toBeUndefined();
  expect(result.items).toEqual([]);
  expect(exitCode(result)).toBe(0);
  expect(readJson(join(dir, "dist/porch/manifest.json"))).toMatchObject({
    icon: "mdi:coach-lamp",
    description: "The porch light.",
    minSize: { w: 1, h: 1 },
    maxSize: { w: 4, h: 4 },
  });
});
