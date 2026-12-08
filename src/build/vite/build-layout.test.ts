import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("a dynamic import builds into index.js and its stylesheet into index.css, with no chunks", async () => {
  const lazy = runCopy("layout");
  try {
    const dir = join(lazy, "src", "a");
    writeFileSync(join(dir, "panel.css"), ".lazy-panel { color: red; }\n");
    writeFileSync(
      join(dir, "panel.ts"),
      'import "./panel.css";\nexport const panel = () => "lazy-panel";\n',
    );
    const entry = join(dir, "index.tsx");
    writeFileSync(
      entry,
      readFileSync(entry, "utf8").replace(
        "const node =",
        'void import("./panel");\n    const node =',
      ),
    );
    const out = join(lazy, "dist");
    await buildWidgets({ srcDir: join(lazy, "src"), outDir: out, only: ["a"] });

    expect(readdirSync(join(out, "a")).sort()).toEqual(["index.css", "index.js", "manifest.json"]);
    const js = readFileSync(join(out, "a", "index.js"), "utf8");
    expect(js).toContain("lazy-panel");
    expect(js).not.toContain("chunks/");
    expect(readFileSync(join(out, "a", "index.css"), "utf8")).toContain(".lazy-panel");
  } finally {
    rmSync(lazy, { recursive: true, force: true });
  }
});
