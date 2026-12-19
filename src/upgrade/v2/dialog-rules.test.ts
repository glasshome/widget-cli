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

test("C-dialog-open leaves a hold action for the gesture rule and rewrites a press-only helper", async () => {
  const { text, hits } = await rewrite(
    "C-dialog-open",
    lines(
      `import { Widget, useWidgetDialog, useWidgetGestures } from ${SDK};`,
      "export function W() {",
      "  const { openDialog } = useWidgetDialog();",
      "  const g = useWidgetGestures(() => ({ hold: { action: openDialog } }));",
      "  const more = () => openDialog();",
      "  return <Widget sheet={() => <b />}><button ref={g} onClick={more} /></Widget>;",
      "}",
    ),
  );
  expect(text).toContain("hold: { action: openDialog }");
  expect(text).toContain("const more = () => widget.openSheet();");
  expect(hits).toEqual(["fix:5", "done:6"]);
});

test("C-dialog-open lists an open inside a timer and leaves it", async () => {
  const { text, hits } = await rewrite(
    "C-dialog-open",
    lines(
      `import { useWidgetDialog } from ${SDK};`,
      "export function W(props) {",
      "  const { setShowDialog } = useWidgetDialog();",
      "  setTimeout(() => setShowDialog(props.on), 10);",
      "  return <b />;",
      "}",
    ),
  );
  expect(text).toContain("setShowDialog(props.on)");
  expect(hits).toEqual(["fix:4"]);
});

test("C-dialog-open reads a binding's references in its own file when the SDK types are installed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-rules-"));
  dirs.push(dir);
  const sdk = join(dir, "node_modules/@glasshome/widget-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({ name: "@glasshome/widget-sdk", version: "1.36.0", types: "index.d.ts" }),
  );
  writeFileSync(
    join(sdk, "index.d.ts"),
    "export declare function useWidgetDialog(): { setShowDialog(open: boolean): void };\n",
  );
  const widget = (extra: string) =>
    lines(
      `import { useWidgetDialog } from ${SDK};`,
      "export function W() {",
      "  const { setShowDialog } = useWidgetDialog();",
      extra,
      "  const press = () => setShowDialog(false);",
      "  return <button onClick={press} />;",
      "}",
    );
  for (const name of ["a", "b"]) {
    mkdirSync(join(dir, "src", name), { recursive: true });
    writeFileSync(join(dir, "src", name, "index.tsx"), widget("  const pad = 1;".repeat(1)));
  }
  const run = await runRules(dir, { only: ["C-dialog-open"] });
  expect(run.hits.map(({ file, line, status }) => `${file}:${line}:${status}`).sort()).toEqual([
    "src/a/index.tsx:5:done",
    "src/b/index.tsx:5:done",
  ]);
});

test("C-own-dialog lists a destructive footer button as a danger action", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(
    join(dir, "src/w/index.tsx"),
    lines(
      'import { Button, ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle } from "@glasshome/ui";',
      "export function W(props) {",
      "  return (",
      "    <ResponsiveDialog open={props.open} onOpenChange={props.close}>",
      "      <ResponsiveDialogContent>",
      "        <ResponsiveDialogHeader>",
      '          <ResponsiveDialogTitle>{t("todo.delete")}</ResponsiveDialogTitle>',
      "        </ResponsiveDialogHeader>",
      "        <ResponsiveDialogFooter>",
      '          <Button onClick={keep}>{t("common.cancel")}</Button>',
      '          <Button variant="destructive" onClick={remove}>{t("todo.delete")}</Button>',
      "        </ResponsiveDialogFooter>",
      "      </ResponsiveDialogContent>",
      "    </ResponsiveDialog>",
      "  );",
      "}",
    ),
  );
  const run = await runRules(dir, { only: ["C-own-dialog"] });
  expect(run.hits.map((h) => h.message)).toEqual([
    'Open a confirm from the tap: widget.openSheet({ title: t("todo.delete"), actions: [{ label: t("common.cancel"), run: keep }, { label: t("todo.delete"), run: remove, tone: "danger" }] }).',
  ]);
});

test("C-own-dialog lists a destructive button that is not last, since it draws as an outline", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shell-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(
    join(dir, "src/w/index.tsx"),
    lines(
      'import { Button, ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogFooter, ResponsiveDialogHeader, ResponsiveDialogTitle } from "@glasshome/ui";',
      "export function W(props) {",
      "  return (",
      "    <ResponsiveDialog open={props.open} onOpenChange={props.close}>",
      "      <ResponsiveDialogContent>",
      "        <ResponsiveDialogHeader>",
      '          <ResponsiveDialogTitle>{t("todo.edit")}</ResponsiveDialogTitle>',
      "        </ResponsiveDialogHeader>",
      "        <ResponsiveDialogFooter>",
      '          <Button variant="destructive" onClick={remove}>{t("todo.delete")}</Button>',
      '          <Button onClick={save}>{t("todo.save")}</Button>',
      "        </ResponsiveDialogFooter>",
      "      </ResponsiveDialogContent>",
      "    </ResponsiveDialog>",
      "  );",
      "}",
    ),
  );
  const run = await runRules(dir, { only: ["C-own-dialog"] });
  expect(run.hits.map((h) => `${h.status}:${h.line} ${h.message}`)).toEqual([
    'fix:4 Open a confirm from the tap: widget.openSheet({ title: t("todo.edit"), actions: [{ label: t("todo.delete"), run: remove, tone: "danger" }, { label: t("todo.save"), run: save }] }).',
    "fix:10 Only the last action draws red in SDK 2; this one draws as an outline. Move it last if it is the main action.",
  ]);
});
