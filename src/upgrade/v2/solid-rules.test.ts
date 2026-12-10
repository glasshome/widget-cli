import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuleId } from "../rules";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";

const FIXTURES = join(import.meta.dir, "fixtures");

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function rewrite(id: RuleId, source: string) {
  const dir = mkdtempSync(join(tmpdir(), "solid-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(join(dir, "src/w/index.tsx"), source);
  const run = await runRules(dir, { only: [id] });
  return {
    text: readFileSync(join(dir, "src/w/index.tsx"), "utf8"),
    hits: run.hits.map(({ status, line }) => `${status}:${line}`),
  };
}

test("S2-batch keeps the comments inside the callback and leaves an early return alone", async () => {
  const source = [
    'import { batch } from "solid-js";',
    "export function a(setA, setB) {",
    "  batch(() => {",
    "    // first",
    "    setA(1);",
    "    setB(2); // second",
    "  });",
    "}",
    "export function b(setA) {",
    "  batch(() => {",
    "    if (!setA) return;",
    "    setA(1);",
    "  });",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-batch", source);
  expect(text).toContain("  // first\n  setA(1);\n  setB(2); // second\n}");
  expect(text).toContain("batch(() => {\n    if (!setA) return;");
  expect(hits).toEqual(["done:3", "fix:8"]);
});

test("S2-split-props leaves a statement with a comment in it", async () => {
  const source = [
    'import { splitProps } from "solid-js";',
    "export function W(props) {",
    '  const [local, rest] = splitProps(props, ["a"] /* keep */);',
    "  return <div {...rest}>{local.a}</div>;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-split-props", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:3"]);
});

test("S2-error-boundary leaves a destructured error parameter", async () => {
  const source = [
    'import { ErrorBoundary } from "solid-js";',
    "export function W() {",
    "  return <ErrorBoundary fallback={({ message }) => <p>{message}</p>}>x</ErrorBoundary>;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-error-boundary", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:3"]);
});

test("no rule touches a keyed Show, which Solid 2 keeps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "solid-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  const source = [
    'import { Show } from "solid-js";',
    "export function W(props) {",
    "  return <Show keyed when={props.room}>{(r) => <b>{r.name}</b>}</Show>;",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "src/w/index.tsx"), source);
  const run = await runRules(dir);
  expect(readFileSync(join(dir, "src/w/index.tsx"), "utf8")).toBe(source);
  expect(run.hits.filter((hit) => hit.file === "src/w/index.tsx")).toEqual([]);
});

test("S2-index rewrites nested lists in one run", async () => {
  const source = [
    'import { Index } from "solid-js";',
    "export function W(props) {",
    "  return (",
    "    <Index each={props.a}>{(row) => <Index each={row().b}>{(cell) => cell()}</Index>}</Index>",
    "  );",
    "}",
    "",
  ].join("\n");
  const { text } = await rewrite("S2-index", source);
  expect(text).toContain(
    "<For each={props.a} keyed={false}>{(row) => <For each={row().b} keyed={false}>{(cell) => cell()}</For>}</For>",
  );
  expect(text).not.toContain("<Index");
});

test("S2-events-ns lists a custom event it cannot name and keeps the handler", async () => {
  const source = ["export function W(go) {", "  return <b on:my-event={go} />;", "}", ""].join(
    "\n",
  );
  const { text, hits } = await rewrite("S2-events-ns", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:2"]);
});

test("S2-bool-attr rewrites a nullable boolean as check and leaves a string alone", async () => {
  const source = [
    "declare const maybe: () => boolean | undefined;",
    "declare const word: () => string;",
    "export function W() {",
    "  return <b data-a={maybe()} data-b={word()} />;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-bool-attr", source);
  expect(text).toContain(
    'data-a={maybe() == null ? undefined : maybe() ? "true" : "false"} data-b={word()}',
  );
  expect(hits).toEqual(["check:4"]);
});

test("S2-on-mount keeps a callback that returns a value", async () => {
  const source = [
    'import { onMount } from "solid-js";',
    "export function W() {",
    "  onMount(() => {",
    "    return 1;",
    "  });",
    "  return <b />;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-on-mount", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:3"]);
});

test("S2-effect-on lists an on call it has no compute form for", async () => {
  const source = [
    'import { createEffect, on } from "solid-js";',
    "declare const store: { n: number };",
    "export function W() {",
    "  createEffect(on(store.n, (v) => v));",
    "  return <b />;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-effect-on", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:4"]);
});

test("S2-create-root wraps a root nested in an effect once", async () => {
  const source = [
    'import { createEffect, createRoot } from "solid-js";',
    "declare function stop(): void;",
    "createEffect(() => [], () => {",
    "  createRoot(() => stop());",
    "});",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-create-root", source);
  expect(text).toContain("runWithOwner(null, () => createRoot(() => stop()));");
  expect(hits).toEqual(["check:4"]);
});

test("S2-frozen-prop leaves a props read outside a component's top level", async () => {
  const source = [
    "export function helper(props) {",
    "  const size = props.size;",
    "  return size;",
    "}",
    "export function W(props) {",
    "  const items = () => props.items;",
    "  return <b>{items()}</b>;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-frozen-prop", source);
  expect(text).toBe(source);
  expect(hits).toEqual([]);
});

test("S2-read-after-write lists each stale read once and skips reads after flush", async () => {
  const source = [
    'import { createSignal, flush } from "solid-js";',
    "export function go(v: number) {",
    "  const [n, setN] = createSignal(0);",
    "  setN(v);",
    "  const a = n();",
    "  const b = n();",
    "  flush();",
    "  return a + b + n();",
    "}",
    "",
  ].join("\n");
  const { hits } = await rewrite("S2-read-after-write", source);
  expect(hits).toEqual(["fix:5", "fix:6"]);
});

test("S2-provider leaves a namespace import's Provider", async () => {
  const source = [
    'import * as Lib from "lib";',
    "export function W(props) {",
    "  return <Lib.Provider value={1}>{props.children}</Lib.Provider>;",
    "}",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-provider", source);
  expect(text).toBe(source);
  expect(hits).toEqual([]);
});

test("S2-apply-block leaves an apply step whose body is a function", async () => {
  const source = [
    'import { createEffect } from "solid-js";',
    "declare const n: () => number;",
    "declare function stop(): void;",
    "createEffect(n, (v) => () => stop());",
    "",
  ].join("\n");
  const { text } = await rewrite("S2-apply-block", source);
  expect(text).toBe(source);
});

test("S2-effect-on lists a callback that returns a value", async () => {
  const source = [
    'import { createEffect, on } from "solid-js";',
    "declare const n: () => number;",
    "createEffect(on(n, (v) => {",
    "  return () => v;",
    "}));",
    "",
  ].join("\n");
  const { text, hits } = await rewrite("S2-effect-on", source);
  expect(text).toBe(source);
  expect(hits).toEqual(["fix:3"]);
});

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;

for (const rule of UPGRADE_RULES.filter((r) => r.family === "S2")) {
  test(`${rule.id} emits no status stronger than its kind ${rule.kind}`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBeLessThanOrEqual(KIND_RANK[rule.kind]);
  });
}
