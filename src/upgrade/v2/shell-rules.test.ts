import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuleId } from "../rules";
import { runRules } from "./engine";

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function rewrite(id: RuleId, source: string) {
  const dir = mkdtempSync(join(tmpdir(), "shell-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(join(dir, "src/w/index.tsx"), source);
  const run = await runRules(dir, { only: [id] });
  const text = readFileSync(join(dir, "src/w/index.tsx"), "utf8");
  return { text, hits: run.hits.map(({ status, line }) => `${status}:${line}`) };
}

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;
const SDK = '"@glasshome/widget-sdk"';

test("C-gestures-ref deletes a dispose in an arrow and lists it", async () => {
  const { text, hits } = await rewrite(
    "C-gestures-ref",
    lines(
      'import { onCleanup } from "solid-js";',
      `import { useWidgetGestures } from ${SDK};`,
      "export function W() {",
      "  const g = useWidgetGestures(() => ({ tap: go }));",
      "  onCleanup(() => g.dispose());",
      "  return <div ref={g.bindElement} onPointerDown={g.onPointerDown} />;",
      "}",
    ),
  );
  expect(text).toContain("<div ref={g} />");
  expect(text).not.toContain("dispose");
  expect(text).not.toContain("onCleanup");
  expect(hits).toEqual(["check:4"]);
});

test("C-variant deletes a computed variant and lists it", async () => {
  const { text, hits } = await rewrite(
    "C-variant",
    lines(
      `import { Widget } from ${SDK};`,
      "export function W(props) {",
      "  return <Widget variant={props.look}>a</Widget>;",
      "}",
    ),
  );
  expect(text).toContain("<Widget>a</Widget>");
  expect(hits).toEqual(["check:3"]);
});

test("C-color-value leaves a disc whose handler reads the colour another way", async () => {
  const { text, hits } = await rewrite(
    "C-color-value",
    lines(
      `import { ColorDisc, parseColor } from ${SDK};`,
      "export function W() {",
      "  return (",
      "    <ColorDisc",
      "      value={parseColor(`hsb(${h()}, ${s()}%, 100%)`)}",
      '      onChangeEnd={(c) => send(c.getChannelValue("brightness"))}',
      "    />",
      "  );",
      "}",
    ),
  );
  expect(text).toContain("parseColor(`hsb(");
  expect(hits).toEqual(["fix:4"]);
});
