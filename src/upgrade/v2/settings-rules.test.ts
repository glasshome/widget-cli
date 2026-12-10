import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";

const FIXTURES = join(import.meta.dir, "fixtures");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function rewrite(id: RuleId, files: Record<string, string> | string) {
  const dir = mkdtempSync(join(tmpdir(), "sdk-rules-"));
  dirs.push(dir);
  const tree = typeof files === "string" ? { "src/w/index.tsx": files } : files;
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const run = await runRules(dir, { only: [id] });
  const read = (path: string) => readFileSync(join(dir, path), "utf8");
  return {
    read,
    text: read("src/w/index.tsx"),
    hits: run.hits.map(({ status, line }) => `${status}:${line}`),
  };
}

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;

test("C-config-fold folds a chain of extends into one spread and lists a non-object argument", async () => {
  const { text, hits } = await rewrite(
    "C-config-fold",
    lines(
      'import { defineConfig, field } from "@glasshome/widget-sdk";',
      "declare const more: object;",
      "const base = defineConfig({ a: field.number() });",
      "export const next = base.extend({ b: field.number() }).extend({ c: field.number() });",
      "export const odd = defineConfig(more);",
    ),
  );
  expect(text).toContain("const base = { a: field.number() };");
  expect(text).toContain("{ ...base, b: field.number(), c: field.number() }");
  expect(text).toContain("defineConfig(more)");
  expect(hits).toEqual(["done:3", "done:4", "fix:5"]);
});

test("C-config-check lists a refine on a named shape", async () => {
  const { hits } = await rewrite(
    "C-config-check",
    lines(
      'import { defineConfig, field } from "@glasshome/widget-sdk";',
      "const shape = defineConfig({ a: field.number() });",
      "export const checked = shape.superRefine(() => {});",
    ),
  );
  expect(hits).toEqual(["fix:3"]);
});

test("C-inline-sdk leaves an sdkVersion outside the manifest", async () => {
  const source = lines(
    'import { defineWidget } from "@glasshome/widget-sdk";',
    'export const other = { sdkVersion: "^1.0.0" };',
    'export default defineWidget({ manifest: { name: "a" }, component: () => <b /> });',
  );
  const { text, hits } = await rewrite("C-inline-sdk", source);
  expect(text).toBe(source);
  expect(hits).toEqual([]);
});

test("C-zod lists z.enum and z.array of a non-string, and rewrites nothing for them", async () => {
  const source = lines(
    'import { useWidgetState, z } from "@glasshome/widget-sdk";',
    "export function W() {",
    '  const [a] = useWidgetState("a", z.enum(["x", "y"]), "x");',
    '  const [b] = useWidgetState("b", z.array(z.number()), []);',
    "  return <b>{a()}{b().length}</b>;",
    "}",
  );
  const { text, hits } = await rewrite("C-zod", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:3", "fix:4"]);
});

test("C-zod drops the z import once nothing reads it", async () => {
  const { text } = await rewrite(
    "C-zod",
    lines(
      'import { useWidgetState, z } from "@glasshome/widget-sdk";',
      "export function W() {",
      '  const [a] = useWidgetState("a", z.boolean(), false);',
      "  return <b>{String(a())}</b>;",
      "}",
    ),
  );
  expect(text).toContain('import { useWidgetState } from "@glasshome/widget-sdk";');
  expect(text).toContain('useWidgetState("a", false)');
});

test("C-component-return leaves a component that returns elements", async () => {
  const source = lines(
    'import { defineWidget } from "@glasshome/widget-sdk";',
    'export default defineWidget({ manifest: { name: "a" }, component: () => <b>{"x"}</b> });',
  );
  const { text, hits } = await rewrite("C-component-return", source);
  expect(text).toBe(source);
  expect(hits).toEqual([]);
});

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;

for (const rule of UPGRADE_RULES.filter((r) => r.family === "C")) {
  test(`${rule.id} emits exactly the status its kind ${rule.kind} names`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBe(KIND_RANK[rule.kind]);
  });
}
