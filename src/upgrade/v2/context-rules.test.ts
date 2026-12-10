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
  const dir = mkdtempSync(join(tmpdir(), "context-rules-"));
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
const SDK = '"@glasshome/widget-sdk"';

test("C-context leaves a hook called in a module-level helper", async () => {
  const source = lines(
    `import { useMaterial } from ${SDK};`,
    "export const read = () => useMaterial();",
  );
  const { text, hits } = await rewrite("C-context", source);
  expect(text).toBe(source);
  expect(hits).toEqual([]);
});

test("a hoisted widget binding turns an expression body into a block and avoids a taken name", async () => {
  const { text } = await rewrite(
    "C-use-widget-reduced-motion",
    lines(
      `import { useReducedMotion } from ${SDK};`,
      "const widget = 1;",
      "export const W = (props) => <b>{String(useReducedMotion()())}{widget}</b>;",
    ),
  );
  expect(text).toContain("const widget2 = useWidget();");
  expect(text).toContain("return (<b>{String(widget2.reducedMotion())}{widget}</b>);");
});

test("a hoisted widget binding reuses the one the component already has", async () => {
  const { text } = await rewrite(
    "C-use-widget-asset",
    lines(
      `import { asset, useWidget } from ${SDK};`,
      "export function W(props) {",
      "  const me = useWidget();",
      '  return <img src={asset("a.png") ?? me.name()} />;',
      "}",
    ),
  );
  expect(text).toContain('me.asset("a.png")');
  expect(text).not.toContain("widget2");
  expect(text).not.toContain("const widget =");
});

test("C-language leaves a name the component declares itself", async () => {
  const source = lines(
    `import { formatNumber } from ${SDK};`,
    "export function W(props) {",
    "  const formatNumber = (v: number) => String(v);",
    "  return <b>{formatNumber(props.n)}</b>;",
    "}",
  );
  const { text, hits } = await rewrite("C-language", source);
  expect(text).toContain("const formatNumber = (v: number)");
  expect(text).not.toContain("useTranslation()");
  expect(hits.filter((h) => h.startsWith("fix"))).toEqual([]);
});

test("C-camera lists a camera whose element has children or spread props", async () => {
  const { text, hits } = await rewrite(
    "C-camera",
    lines(
      `import { CameraStream, Widget } from ${SDK};`,
      "export function W(props) {",
      "  return (",
      "    <Widget>",
      "      <CameraStream {...props.stream} />",
      "      <CameraStream entityId={props.a} muted={true}></CameraStream>",
      "    </Widget>",
      "  );",
      "}",
    ),
  );
  expect(text).toContain("<CameraStream {...props.stream} />");
  expect(text).toContain("<CameraStream entityId={props.a} muted={true}></CameraStream>");
  expect(hits).toEqual(["fix:5", "fix:6"]);
});

test("C-camera drops muted when it is true and renames kind to via", async () => {
  const { text } = await rewrite(
    "C-camera",
    lines(
      `import { CameraStream, Widget } from ${SDK};`,
      "export function W(props) {",
      '  return <Widget><CameraStream entityId={props.a} kind="image" muted={true} class="rounded" /></Widget>;',
      "}",
    ),
  );
  expect(text).toContain('<Widget.Camera entity={camera()} via="image" class="rounded" />');
});

test("C-use-widget-state leaves a call whose schema is a zod chain", async () => {
  const source = lines(
    `import { useWidgetState, z } from ${SDK};`,
    "export function W() {",
    '  const [a] = useWidgetState("a", z.string().default("x"), "x");',
    "  return <b>{a()}</b>;",
    "}",
  );
  const { text } = await rewrite("C-use-widget-state", source);
  expect(text).toBe(source);
});

test("C-use-widget-intersection keeps a signal something else reads", async () => {
  const { text, hits } = await rewrite(
    "C-use-widget-intersection",
    lines(
      'import { createSignal } from "solid-js";',
      `import { useIntersectionPause } from ${SDK};`,
      "export function W() {",
      "  const [el, setEl] = createSignal<HTMLElement>();",
      "  const paused = useIntersectionPause(el);",
      "  return <b ref={setEl}>{String(paused())}{String(el()?.id)}</b>;",
      "}",
    ),
  );
  expect(text).toContain("const [el, setEl] = createSignal<HTMLElement>();");
  expect(text).toContain("<b ref={setEl}>");
  expect(hits).toEqual(["check:6"]);
});

test("C-use-widget-dialog keeps the call while a binding is read in its own component", async () => {
  const source = lines(
    `import { useWidgetDialog } from ${SDK};`,
    "export function W() {",
    "  const { openDialog } = useWidgetDialog();",
    "  return <button onClick={openDialog} />;",
    "}",
  );
  const { text } = await rewrite("C-use-widget-dialog", source);
  expect(text).toBe(source);
});

test("C-copy replaces an expression-bodied handler's call and lists a stored result", async () => {
  const { text, hits } = await rewrite(
    "C-copy",
    lines(
      `import { copyText } from ${SDK};`,
      "export function W(props) {",
      "  const go = () => copyText(props.code);",
      "  const done = copyText(props.code);",
      "  return <b onClick={go}>{String(done)}</b>;",
      "}",
    ),
  );
  expect(text).toContain("const go = () => undefined;");
  expect(text).toContain("const done = copyText(props.code);");
  expect(hits).toEqual(["check:3", "fix:4"]);
});

test("C-state-verdict leaves a comparison on anything but a state setter", async () => {
  const source = lines(
    `import { useWidgetState, z } from ${SDK};`,
    "declare function go(): string;",
    "export function W() {",
    '  const [a] = useWidgetState("a", z.number(), 0);',
    '  return <b>{String(go() === "ok")}{a()}</b>;',
    "}",
  );
  const { text } = await rewrite("C-state-verdict", source);
  expect(text).toBe(source);
});

test("C-context-type renames the type in every position", async () => {
  const { text } = await rewrite(
    "C-context-type",
    lines(
      `import type { ReactiveWidgetContext, WidgetContext } from ${SDK};`,
      "export type A = ReactiveWidgetContext;",
      "export type B = WidgetContext;",
    ),
  );
  expect(text).toContain("export type A = WidgetHandle;");
  expect(text).toContain("export type B = WidgetHandle;");
});

test("C-host-exports lists every name of its rule data and nothing else", async () => {
  const names = UPGRADE_RULES.find((r) => r.id === "C-host-exports")?.names.flatMap((e) =>
    typeof e.names === "string" ? [] : [...e.names],
  );
  const { hits } = await rewrite(
    "C-host-exports",
    lines(
      `import { ${(names ?? []).join(", ")}, defineWidget } from ${SDK};`,
      "export default defineWidget;",
    ),
  );
  expect(hits).toHaveLength(names?.length ?? -1);
});

test("the whole rule set turns an SDK 1 widget into one a second run leaves alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "context-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(
    join(dir, "src/w/index.tsx"),
    lines(
      `import { Widget, useMaterial, useWidgetContext, useWidgetDimensions, useReducedMotion, useWidgetState, isDark, asset, formatNumber, z } from ${SDK};`,
      "export default function W(props) {",
      "  const ctx = useWidgetContext();",
      "  const dims = useWidgetDimensions();",
      "  const reduced = useReducedMotion();",
      '  const [mode, setMode] = useWidgetState("mode", z.string(), "auto");',
      "  const ink = () => (isDark() ? useMaterial().terms.ink : asset('x.png'));",
      "  return <Widget>{ctx.dimensions().width}{dims().height}{String(reduced())}{mode()}{ink()}{formatNumber(1)}</Widget>;",
      "}",
    ),
  );
  await runRules(dir);
  const first = readFileSync(join(dir, "src/w/index.tsx"), "utf8");
  expect(first).toContain("useWidget");
  expect(first).not.toContain("useWidgetContext");
  expect(first).not.toContain("useWidgetDimensions");
  expect(first).toContain('widget.state("mode", "auto")');
  expect((await runRules(dir)).edits).toBe(0);
});

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;

for (const rule of UPGRADE_RULES.filter(
  (r) =>
    r.family === "C" &&
    r.id.match(/^C-(host|material|context|language|state|copy|sheet|camera|developer|use-widget)/),
)) {
  test(`${rule.id} emits exactly the status its kind ${rule.kind} names`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBe(KIND_RANK[rule.kind]);
  });
}
