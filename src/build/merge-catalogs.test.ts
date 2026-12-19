import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCopy as copyFixture } from "../../test-fixtures/run-copy";
import { mergeCatalogs } from "./merge-catalogs";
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

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("a shared catalog merges under the widget's own", () => {
  expect(
    mergeCatalogs("power", { title: "Power" }, [
      { folder: "_energy-shared", catalog: { kwh: "{value} kWh" } },
    ]),
  ).toEqual({ catalog: { title: "Power", kwh: "{value} kWh" }, items: [] });
});

test("a key in two catalogs is a CHECK-key-clash", () => {
  expect(
    mergeCatalogs("power", { kwh: "kWh" }, [
      { folder: "_energy-shared", catalog: { kwh: "{value} kWh" } },
    ]).items,
  ).toEqual([
    {
      status: "error",
      file: "src/power/locales/en.json",
      rule: "CHECK-key-clash",
      message: "kwh is in src/power/locales/en.json and src/_energy-shared/locales/en.json.",
      fix: "Keep the key in one catalog.",
      doc: "https://glasshome.app/md/widgets/widget-cli#check-key-clash",
    },
  ]);
});

test("a manifest. key in a shared catalog is a CHECK-shared-manifest", () => {
  const result = mergeCatalogs("power", {}, [
    { folder: "common", catalog: { "manifest.name": "X" } },
  ]);
  expect(result.items[0]).toMatchObject({
    status: "error",
    rule: "CHECK-shared-manifest",
    file: "src/common/locales/en.json",
  });
  expect(result.catalog).toEqual({});
});

test("a shared catalog reaches every widget that imports it", async () => {
  const dir = runCopy("shared-catalog");
  const result = await runBuild(dir);
  expect(result.items).toEqual([]);
  expect(result.widgets.map((w) => [w.name, w.shared])).toEqual([
    ["a", ["_shared"]],
    ["b", ["_shared"]],
  ]);
  expect(readJson(join(dir, "dist/a/locales/en.json"))).toMatchObject({
    title: "A",
    kwh: "{value} kWh",
  });
  expect(readJson(join(dir, "dist/b/locales/de.json")).kwh).toBe("{value} kWh");
  expect(existsSync(join(dir, "dist/_shared"))).toBe(false);
});

test("a key a widget and its shared folder both define fails the build", async () => {
  const dir = runCopy("shared-catalog");
  writeFileSync(join(dir, "src/a/locales/en.json"), '{"title":"A","kwh":"kWh"}');
  const result = await runBuild(dir);
  expect(result.items.map((item) => item.rule)).toEqual(["CHECK-key-clash"]);
  expect(result.widgets.map((w) => w.name)).toEqual(["b"]);
});

test("a shared file no bundle imports is not checked against the catalog", async () => {
  const dir = runCopy("shared-catalog");
  writeFileSync(
    join(dir, "src/_shared/unused.ts"),
    'import { useTranslation } from "@glasshome/widget-sdk";\nexport const k = () => useTranslation().t("missing");\n',
  );
  expect((await runBuild(dir)).items).toEqual([]);
});

test("the bundled messages hold the shared English the sidecar holds", async () => {
  const dir = runCopy("shared-catalog");
  expect((await runBuild(dir)).items).toEqual([]);
  const a = readFileSync(join(dir, "dist/a/index.js"), "utf8");
  const b = readFileSync(join(dir, "dist/b/index.js"), "utf8");
  expect(a).toContain('title: ["A"]');
  expect(a).toContain('kwh: [{ arg: "value" }, " kWh"]');
  expect(b).toContain('kwh: [{ arg: "value" }, " kWh"]');
  expect(b).not.toContain("__GLASSHOME_SHARED_MESSAGES__");
});
