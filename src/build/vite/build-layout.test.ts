import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCopy } from "../../../test-fixtures/run-copy";
import { buildWidgets } from "./index";

const fx = runCopy("layout");

afterAll(() => {
  rmSync(fx, { recursive: true, force: true });
});

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

test("each widget builds into its own dist folder, and the registry points into it", async () => {
  const dist = join(fx, "dist");
  await buildWidgets({ srcDir: join(fx, "src"), outDir: dist });

  expect(readdirSync(dist).sort()).toEqual(["a", "b", "registry.json"]);
  expect(readdirSync(join(dist, "a")).sort()).toEqual(["index.css", "index.js", "manifest.json"]);
  expect(readJson(join(dist, "registry.json")).widgets[0]).toMatchObject({
    bundleUrl: "./a/index.js",
    cssUrl: "./index.css",
  });
});
