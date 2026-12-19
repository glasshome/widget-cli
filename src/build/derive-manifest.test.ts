import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { addMessagesKey, runCopy } from "../../test-fixtures/run-copy";
import { exitCode } from "../cli/report";
import { renderScaffold } from "../scaffold/render";
import { deriveManifest, titleCase } from "./derive-manifest";
import { runBuild } from "./run-build";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeRun(files: Record<string, string>): string {
  const dir = runCopy("derive");
  made.push(dir);
  rmSync(dir, { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const porchFiles = () => renderScaffold({ name: "porch", description: "The porch light." });
const minSize = { w: 1, h: 1 };
const maxSize = { w: 4, h: 4 };

test("a folder name becomes a title", () => {
  expect(titleCase("binary-sensor")).toBe("Binary Sensor");
  expect(titleCase("hello")).toBe("Hello");
});

test("the name, size and example come from the folder when nothing is authored", () => {
  expect(
    deriveManifest({
      folder: "porch",
      authored: { minSize, maxSize },
      defaultConfig: { mode: "auto" },
    }),
  ).toEqual({
    name: "Porch",
    defaultSize: minSize,
    examples: [{ label: "Porch", size: minSize, config: { mode: "auto" } }],
  });
});

test("an authored name and example win, and the first example sizes the default", () => {
  const examples = [{ label: "Night", size: { w: 2, h: 1 }, config: {} }];
  expect(
    deriveManifest({
      folder: "porch",
      authored: { name: "Front porch", minSize, maxSize, examples },
      defaultConfig: {},
    }),
  ).toEqual({ name: "Front porch", defaultSize: { w: 2, h: 1 }, examples });
});

test("an authored default size sizes the derived example", () => {
  const derived = deriveManifest({
    folder: "porch",
    authored: { minSize, maxSize, defaultSize: { w: 3, h: 2 } },
    defaultConfig: {},
  });
  expect(derived.examples).toEqual([{ label: "Porch", size: { w: 3, h: 2 }, config: {} }]);
});

test("the porch builds with a derived name, example and messages", async () => {
  const dir = writeRun(porchFiles());
  writeFileSync(join(dir, "src/porch/locales/en.json"), '{"porch.title":"Porch lamp"}');
  expect(exitCode(await runBuild(dir))).toBe(0);
  expect(readJson(join(dir, "dist/porch/manifest.json"))).toMatchObject({
    name: "Porch",
    defaultSize: { w: 1, h: 1 },
    examples: [{ label: "Porch", size: { w: 1, h: 1 }, config: { entity: [] } }],
  });
  expect(readJson(join(dir, "dist/porch/locales/en.json"))["manifest.name"]).toBe("Porch");
  expect(readFileSync(join(dir, "dist/porch/index.js"), "utf8")).toContain("Porch lamp");
});

test("an authored messages key wins over the transform", async () => {
  const dir = writeRun(porchFiles());
  writeFileSync(join(dir, "src/porch/locales/en.json"), '{"porch.title":"Porch lamp"}');
  addMessagesKey(dir, "porch", { "porch.title": "Authored title" });
  expect(exitCode(await runBuild(dir))).toBe(0);
  const bundle = readFileSync(join(dir, "dist/porch/index.js"), "utf8");
  expect(bundle).toContain("Authored title");
  expect(bundle).not.toContain("Porch lamp");
});

test("the registry lists each widget's derived capabilities as its built manifest does", async () => {
  const dir = writeRun(porchFiles());
  writeFileSync(join(dir, "src/porch/locales/en.json"), '{"porch.title":"Porch lamp"}');
  expect(exitCode(await runBuild(dir))).toBe(0);
  const { capabilities } = readJson(join(dir, "dist/porch/manifest.json"));
  expect(capabilities.length).toBeGreaterThan(0);
  expect(readJson(join(dir, "dist/registry.json")).widgets[0].capabilities).toEqual(capabilities);
});
