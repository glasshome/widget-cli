import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { type RuleId } from "../rules";
import { applyRules, type RuleContext, runRules } from "./engine";

function project(files: Record<string, string>): string {
  const dir = fixtureRun(join(import.meta.dir, "fixtures", "SDK-config", "before"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const readJson = (dir: string, path: string) => JSON.parse(read(dir, path));
const only = (rule: RuleId) => ({ only: [rule] });

test("P-deps leaves workspace and SDK 2 ranges alone", async () => {
  const text = JSON.stringify({
    devDependencies: { "@glasshome/widget-sdk": "workspace:*", "solid-js": "^2.1.0" },
  });
  const dir = project({ "package.json": text });
  expect((await runRules(dir, only("P-deps"))).edits).toBe(0);
  expect(read(dir, "package.json")).toBe(text);
});

test("P-pkg keeps a build tool a file still imports and a types entry still names", async () => {
  const dir = project({
    "package.json": JSON.stringify({
      name: "x",
      devDependencies: { vite: "^7.0.0", "@types/bun": "latest", "@glasshome/ui": "^1.0.0" },
    }),
    "vite.config.ts": 'import { defineConfig } from "vite";\nexport default defineConfig({});\n',
    "tsconfig.json": '{ // comment\n "compilerOptions": { "types": ["bun"] } }',
  });
  expect((await runRules(dir, only("P-pkg"))).edits).toBe(1);
  expect(readJson(dir, "package.json").devDependencies).toEqual({
    vite: "^7.0.0",
    "@types/bun": "latest",
  });
});

test("P-scripts drops exactly the template scripts and renames them in workflows", async () => {
  const dir = project({
    "package.json": JSON.stringify({
      scripts: {
        build: "tsc --noEmit && vite build",
        dev: "vite build --watch",
        typecheck: "tsc --noEmit",
        test: "bun test",
      },
    }),
    ".github/workflows/ci.yml": "steps:\n  - run: bun run typecheck\n  - run: bun run test\n",
  });
  await runRules(dir, only("P-scripts"));
  expect(readJson(dir, "package.json").scripts).toEqual({
    test: "bun test",
    widget: "glasshome-widget",
  });
  expect(read(dir, ".github/workflows/ci.yml")).toBe(
    "steps:\n  - run: bun widget build\n  - run: bun run test\n",
  );
});

test("P-vite deletes the template config", async () => {
  const template = `import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { glasshomeWidgets } from "@glasshome/widget-sdk/vite";

export default defineConfig({
  // delegateEvents: false — widgets render inside closed shadow roots where Solid's
  // document-level event delegation never sees the target, so onClick/onInput handlers
  // silently do nothing once published. Direct listeners work everywhere.
  plugins: [solid({ solid: { delegateEvents: false } }), ...glasshomeWidgets()],
});
`;
  const dir = project({ "vite.config.ts": template });
  const run = await runRules(dir, only("P-vite"));
  expect(existsSync(join(dir, "vite.config.ts"))).toBe(false);
  expect(run.hits.map((hit) => hit.status)).toEqual(["done"]);
});

test("P-tsconfig changes only the value in a customised file", async () => {
  const dir = project({
    "tsconfig.json":
      '{\n  // keep\n  "compilerOptions": { "jsxImportSource": "solid-js", "types": ["a"] }\n}\n',
  });
  await runRules(dir, only("P-tsconfig"));
  expect(read(dir, "tsconfig.json")).toBe(
    '{\n  // keep\n  "compilerOptions": { "jsxImportSource": "@solidjs/web", "types": ["a"] }\n}\n',
  );
});

test("P-manifest fills a multi-line defineWidget and the icon survives the deleted file", async () => {
  const dir = project({
    "src/porch/index.tsx": "export default defineWidget({\n  component: Porch,\n});\n",
    "src/porch/manifest.json": '{ "name": "porch", "icon": "mdi:door" }',
  });
  await runRules(dir, only("P-manifest"));
  expect(read(dir, "src/porch/index.tsx")).toContain(
    'manifest: { name: "porch", icon: "mdi:door" }',
  );
  expect(existsSync(join(dir, "src/porch/manifest.json"))).toBe(false);
  const icons: (string | undefined)[] = [];
  const probe = {
    project: (_root: string, ctx: RuleContext) => (icons.push(ctx.manifestIcon("porch")), []),
  };
  await applyRules(dir, [{ id: "P-manifest", impl: probe }]);
  expect(icons).toEqual(["mdi:door"]);
});

test("P-agents keeps a skill the author took the marker out of, and a dry run writes nothing", async () => {
  const dir = project({
    "AGENTS.md": "# mine\n",
    ".claude/skills/glasshome-widget/SKILL.md": "mine\n",
  });
  const dry = await runRules(dir, { only: ["P-agents"], dry: true });
  expect(Object.keys(dry.written)).toEqual(["AGENTS.md"]);
  expect(read(dir, "AGENTS.md")).toBe("# mine\n");
  const run = await runRules(dir, only("P-agents"));
  expect(run.edits).toBe(1);
  expect(read(dir, ".claude/skills/glasshome-widget/SKILL.md")).toBe("mine\n");
});
