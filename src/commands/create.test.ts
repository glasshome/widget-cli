import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "../../test-fixtures/run-copy";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "glasshome-create-"));
  made.push(dir);
  return dir;
}

function output(run: ReturnType<typeof cli>): string {
  return run.stdout.toString() + run.stderr.toString();
}

function nextSteps(text: string): string[] {
  const after = text.split("Next steps\n")[1] ?? "";
  return after
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

test("create refuses a missing name without a terminal", () => {
  const run = cli(tempDir(), ["create", "--description", "Says hello", "--yes"]);
  expect(run.exitCode).toBe(1);
  expect(output(run)).toContain(
    "error  missing_flag_no_tty  --name is required when stdin is not a terminal.",
  );
});

test("create refuses a missing description without a terminal", () => {
  const run = cli(tempDir(), ["create", "--name", "porch"]);
  expect(run.exitCode).toBe(1);
  expect(output(run)).toContain("--description is required when stdin is not a terminal.");
});

test("create makes one scoped widget in --dir", () => {
  const dir = tempDir();
  const made = cli(dir, [
    "create",
    "--name",
    "porch",
    "--description",
    "Porch lights",
    "--scope",
    "ada",
    "--dir",
    "porch",
  ]);
  expect(made.exitCode).toBe(0);
  expect(JSON.parse(readFileSync(join(dir, "porch/package.json"), "utf8")).name).toBe("@ada/porch");
  expect(readdirSync(join(dir, "porch/src"))).toEqual(["porch"]);
  expect(nextSteps(output(made))).toEqual([
    "bun widget dev",
    "bun widget publish --bump patch",
    "bun widget upgrade",
    "bunx @glasshome/widget-cli@1 create",
  ]);
});

test("create defaults the folder to ./<name> and refuses an existing one", () => {
  const dir = tempDir();
  const first = cli(dir, ["create", "--name", "porch", "--description", "Porch lights"]);
  expect(first.exitCode).toBe(0);
  expect(existsSync(join(dir, "porch/src/porch/index.tsx"))).toBe(true);
  const again = cli(dir, ["create", "--name", "porch", "--description", "Porch lights"]);
  expect(again.exitCode).toBe(1);
  expect(output(again)).toContain("already exists");
});

test("create inside a workspace says where it installs", () => {
  const root = tempDir();
  writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["*"] }));
  mkdirSync(join(root, "apps"));
  const run = cli(root, [
    "create",
    "--name",
    "porch",
    "--description",
    "Porch lights",
    "--dir",
    "apps/porch",
  ]);
  expect(run.exitCode).toBe(0);
  expect(output(run)).toContain(`Installing at ${root} (workspace root)`);
});
