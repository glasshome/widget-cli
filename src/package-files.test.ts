import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("the package ships no tests and no fixtures", () => {
  const packed = Bun.spawnSync(["bun", "pm", "pack", "--dry-run"], { cwd: root })
    .stdout.toString()
    .split("\n");
  expect(packed.some((line) => line.includes("package.json"))).toBe(true);
  expect(packed.filter((line) => /\.test\.ts$|test-fixtures\/|\/fixtures\//.test(line))).toEqual(
    [],
  );
});

test("playwright is the one optional peer and the icon sets stay dependencies", () => {
  const pkg = readJson(join(root, "package.json"));
  expect(Object.keys(pkg.peerDependenciesMeta)).toEqual(["playwright"]);
  expect(Object.keys(pkg.dependencies)).toEqual(
    expect.arrayContaining(["@iconify-json/lucide", "@iconify-json/mdi", "@iconify/utils"]),
  );
});
