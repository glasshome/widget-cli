import { afterEach, expect, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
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
