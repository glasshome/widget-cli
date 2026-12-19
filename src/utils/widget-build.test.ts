import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCopy as copyFixture } from "../../test-fixtures/run-copy";
import { runBuild } from "../build/run-build";
import { sdkMajorRefusal } from "./widget-build";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runCopy(name: string): string {
  const dir = copyFixture(name);
  made.push(dir);
  return dir;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

test("an SDK 1 project is refused with the upgrade line", () => {
  expect(sdkMajorRefusal(1)).toEqual({
    code: "sdk_major_unsupported",
    message:
      "This project builds with @glasshome/widget-sdk 1. widget-cli 1 builds SDK 2 projects.",
    next: "bunx @glasshome/widget-cli@1 upgrade",
  });
  expect(sdkMajorRefusal(2)).toBeNull();
});

test("runBuild refuses an SDK 1 project before it builds anything", async () => {
  const dir = runCopy("one-widget");
  writeJson(join(dir, "node_modules/@glasshome/widget-sdk/package.json"), {
    name: "@glasshome/widget-sdk",
    version: "1.36.1",
  });
  expect((await runBuild(dir)).refusal?.code).toBe("sdk_major_unsupported");
});
