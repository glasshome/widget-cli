import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { runCopy } from "../../test-fixtures/run-copy";
import { compilerCap, resolvedCompilerVersion } from "./compiler-cap";

const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a compiler minor above the served web refuses", () => {
  expect(compilerCap("2.1.0", "2.0.3")).toEqual({
    code: "compiler_above_cap",
    message:
      "@solidjs/compiler 2.1.0 is newer than the Solid 2.0 the host serves (@solidjs/web 2.0.3).",
    next: "Update @glasshome/widget-sdk.",
  });
});

test("a compiler patch above or below the served web passes", () => {
  expect(compilerCap("2.0.9", "2.0.3")).toBeNull();
  expect(compilerCap("2.0.2", "2.0.3")).toBeNull();
});

test("the project's SDK resolves a 2.0 compiler", () => {
  const dir = runCopy("one-widget");
  copies.push(dir);
  expect(resolvedCompilerVersion(dir)).toMatch(/^2\.0\.\d+$/);
});
