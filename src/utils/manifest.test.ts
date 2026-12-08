import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverWidgets, distPaths } from "./manifest";

const tmpDir = mkdtempSync(join(tmpdir(), "glasshome-discover-"));

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

let fixtureCount = 0;

function project(sdkVersion: string, files: string[]): string {
  const dir = join(tmpDir, `project-${fixtureCount++}`);
  const sdk = join(dir, "node_modules", "@glasshome", "widget-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture" }));
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({ name: "@glasshome/widget-sdk", version: sdkVersion }),
  );
  for (const file of files) {
    mkdirSync(join(dir, "src", file, ".."), { recursive: true });
    writeFileSync(join(dir, "src", file), "{}");
  }
  return dir;
}

describe("discoverWidgets", () => {
  test("on SDK 1 a widget has index.tsx and manifest.json; a shared folder with index.tsx is none", () => {
    const dir = project("1.36.0", [
      "clock/index.tsx",
      "clock/manifest.json",
      "shared/index.tsx",
      "common/index.tsx",
      "_art/index.tsx",
    ]);
    expect(discoverWidgets(dir)).toEqual(["clock"]);
  });

  test("on SDK 2 a widget is index.tsx; common, _ folders and a lone manifest.json are none", () => {
    const dir = project("2.0.0", [
      "clock/index.tsx",
      "common/index.tsx",
      "_art/index.tsx",
      "notes/manifest.json",
    ]);
    expect(discoverWidgets(dir)).toEqual(["clock"]);
  });
});

describe("distPaths", () => {
  test("a widget's build lives in its own dist folder", () => {
    expect(distPaths("/p", "hello")).toEqual({
      dir: "/p/dist/hello",
      js: "/p/dist/hello/index.js",
      css: "/p/dist/hello/index.css",
      manifest: "/p/dist/hello/manifest.json",
    });
  });
});
