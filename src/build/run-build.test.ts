import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCopy as copyFixture } from "../../test-fixtures/run-copy";
import { exitCode } from "../cli/report";
import { runBuild } from "./run-build";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runCopy(name: string): string {
  const dir = copyFixture(name);
  made.push(dir);
  return dir;
}

function appendLine(dir: string, file: string, line: string): void {
  appendFileSync(join(dir, file), `${line}\n`);
}

function replaceIn(dir: string, file: string, from: string, to: string): void {
  const path = join(dir, file);
  writeFileSync(path, readFileSync(path, "utf8").replace(from, to));
}

test("one build writes bundle, catalogs and files under dist/<w>", async () => {
  const result = await runBuild(runCopy("one-widget"));
  expect(result.refusal).toBeUndefined();
  expect(result.items).toEqual([]);
  expect(result.widgets.map((w) => [w.name, w.files])).toEqual([
    ["hello", ["files/note.txt", "index.css", "index.js", "locales/en.json"]],
  ]);
});

test("a t() key missing from the catalog is a CHECK-t-key error", async () => {
  const dir = runCopy("one-widget");
  appendLine(dir, "src/hello/index.tsx", 'export const k = () => useTranslation().t("missing");');
  const result = await runBuild(dir);
  expect(result.items).toEqual([
    {
      status: "error",
      file: "src/hello/index.tsx",
      line: 12,
      rule: "CHECK-t-key",
      message: "missing is not in src/hello/locales/en.json",
      doc: "https://glasshome.app/md/widgets/widget-cli#check-t-key",
    },
  ]);
  expect(exitCode(result)).toBe(1);
});

test("a project without typescript is refused", async () => {
  const result = await runBuild(runCopy("one-widget"), {}, { resolveTypescript: () => null });
  expect(result.refusal?.code).toBe("typescript_missing");
});

test("a type error refuses the build and lists each compiler error", async () => {
  const dir = runCopy("one-widget");
  appendLine(dir, "src/hello/index.tsx", 'export const n: number = "nope";');
  const result = await runBuild(dir);
  expect(result.refusal?.code).toBe("typecheck_failed");
  expect(result.items).toEqual([
    expect.objectContaining({
      status: "error",
      file: "src/hello/index.tsx",
      line: 12,
      rule: "CHECK-types",
    }),
  ]);
  expect(result.widgets).toEqual([]);
});

test("an unknown widget name is refused before anything builds, naming the widgets", async () => {
  const dir = runCopy("one-widget");
  const result = await runBuild(dir, { only: ["helo"] });
  expect(result.refusal).toEqual({
    code: "widget_not_found",
    message: "No widget named helo. Available: hello.",
  });
  expect(existsSync(join(dir, "dist"))).toBe(false);
  expect(exitCode(result)).toBe(1);
});

test("a minSize past maxSize fails the build with CHECK-manifest", async () => {
  const dir = runCopy("one-widget");
  replaceIn(dir, "src/hello/index.tsx", "minSize: { w: 1, h: 1 }", "minSize: { w: 3, h: 1 }");
  const result = await runBuild(dir);
  expect(result.items).toEqual([
    expect.objectContaining({
      status: "error",
      file: "dist/hello/manifest.json",
      rule: "CHECK-manifest",
    }),
  ]);
  expect(exitCode(result)).toBe(1);
});

test("a defaultSize outside minSize and maxSize fails the build with CHECK-manifest", async () => {
  const dir = runCopy("one-widget");
  replaceIn(
    dir,
    "src/hello/index.tsx",
    "capabilities: []",
    "capabilities: [], defaultSize: { w: 3, h: 1 }",
  );
  const result = await runBuild(dir);
  expect(result.items).toEqual([
    expect.objectContaining({
      rule: "CHECK-manifest",
      message: expect.stringContaining("defaultSize"),
    }),
  ]);
  expect(result.widgets).toEqual([]);
});
