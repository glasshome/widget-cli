import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { withQuietStdout } from "../../utils/quiet";
import { buildWidgets } from "./build";

const work = join(
  import.meta.dir,
  "../../../test-fixtures/.runs",
  `jsx-${crypto.randomUUID().slice(0, 8)}`,
);
mkdirSync(work, { recursive: true });
const jsxFixture = join(work, "jsx");
const outDir = join(work, "dist");

cpSync(join(import.meta.dir, "fixtures/jsx"), jsxFixture, { recursive: true });
renameSync(join(jsxFixture, "src/c/index.tsx.fixture"), join(jsxFixture, "src/c/index.tsx"));

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

test("buildWidgets compiles Solid JSX with no plugins passed", async () => {
  await withQuietStdout(() => buildWidgets({ srcDir: join(jsxFixture, "src"), outDir }));
  const js = join(outDir, "c/index.js");
  expect(readFileSync(js, "utf8")).toContain("@solidjs/web");
});

test("vite and the Solid plugin are exact CLI dependencies", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../../../package.json"), "utf8"));
  expect(pkg.dependencies).toMatchObject({ vite: "8.2.4", "@solidjs/vite-plugin": "3.0.1" });
});
