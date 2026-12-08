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

test("C-css-vars passes a name the widget declares and a readable theme name", async () => {
  const { hits } = await rewrite(
    "C-css-vars",
    lines(
      "export function W(el) {",
      '  el.style.setProperty("--own", "1");',
      '  return [el.style.getPropertyValue("--own"), "var(--card)", "var(--nope)"];',
      "}",
    ),
  );
  expect(hits).toEqual(["fix:3"]);
});
