import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cli, runCopy } from "../../test-fixtures/run-copy";
import { addWidgetFiles } from "./add";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(): string {
  const dir = runCopy("one-widget");
  made.push(dir);
  return dir;
}

function output(run: ReturnType<typeof cli>): string {
  return run.stdout.toString() + run.stderr.toString();
}

test("add writes the widget's two files and nothing else", () => {
  expect(Object.keys(addWidgetFiles("porch")).sort()).toEqual([
    "src/porch/index.tsx",
    "src/porch/locales/en.json",
  ]);
});

test("add refuses a missing flag without a terminal", () => {
  const dir = project();
  const run = cli(dir, ["add", "--description", "Says hello"]);
  expect(run.exitCode).toBe(1);
  expect(output(run)).toContain(
    "error  missing_flag_no_tty  --name is required when stdin is not a terminal.",
  );
  const noDescription = cli(dir, ["add", "--name", "porch"]);
  expect(noDescription.exitCode).toBe(1);
  expect(output(noDescription)).toContain(
    "--description is required when stdin is not a terminal.",
  );
});

test("add with both flags writes the widget", () => {
  const dir = project();
  const run = cli(dir, ["add", "--name", "porch", "--description", "Porch lights"]);
  expect(run.exitCode).toBe(0);
  expect(existsSync(join(dir, "src/porch/index.tsx"))).toBe(true);
  expect(existsSync(join(dir, "src/porch/locales/en.json"))).toBe(true);
});

test("add refuses an existing widget and a bad name", () => {
  const dir = project();
  mkdirSync(join(dir, "src/porch"), { recursive: true });
  writeFileSync(join(dir, "src/porch/index.tsx"), "");
  expect(output(cli(dir, ["add", "--name", "porch", "--description", "x"]))).toContain(
    "src/porch/ already exists.",
  );
  expect(output(cli(dir, ["add", "--name", "Porch", "--description", "x"]))).toContain(
    "invalid_request",
  );
});
