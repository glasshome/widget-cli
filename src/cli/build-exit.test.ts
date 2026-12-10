import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCopy } from "../../test-fixtures/run-copy";

const BIN = join(import.meta.dir, "../../bin/cli.ts");
const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function build(dir: string) {
  const home = mkdtempSync(join(tmpdir(), "cli-home-"));
  cleanup.push(dir, home);
  const run = Bun.spawnSync(["bun", BIN, "build"], {
    cwd: dir,
    env: { ...process.env, HOME: home, CI: "1" },
  });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

test("a build that lists only warnings prints them with their rule ids and exits 0", () => {
  const dir = runCopy("one-widget");
  appendFileSync(join(dir, "src/hello/index.tsx"), "\nexport const s = () => localStorage;\n");
  const { code, out } = build(dir);
  expect(out).toContain("LINT-raw-storage");
  expect(code).toBe(0);
});

test("a build with an error exits 1", () => {
  const dir = runCopy("one-widget");
  appendFileSync(join(dir, "src/hello/index.tsx"), '\nexport const n: number = "nope";\n');
  const { code, out } = build(dir);
  expect(out).toContain("CHECK-types");
  expect(code).toBe(1);
});
