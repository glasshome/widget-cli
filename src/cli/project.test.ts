import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCopy } from "../../test-fixtures/run-copy";
import { findInstallRoot, findProject, scopeOf } from "./project";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(name: string): string {
  const dir = runCopy(name);
  made.push(dir);
  return dir;
}

function tempDirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "glasshome-project-"));
  made.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

test("a folder whose package.json depends on the SDK is the project", () => {
  const dir = fixture("one-widget");
  expect(findProject(dir)).toEqual({ ok: true, root: dir });
});

test("a folder inside the project finds the project above it", () => {
  const dir = fixture("one-widget");
  expect(findProject(join(dir, "src/hello"))).toEqual({ ok: true, root: dir });
});

test("a package.json without the SDK refuses with not_a_project", () => {
  const dir = tempDirWith({ "package.json": '{"name":"x"}', "src/a/index.tsx": "" });
  expect(findProject(dir)).toEqual({
    ok: false,
    refusal: {
      code: "not_a_project",
      message: `No widget project at ${dir}: its package.json does not depend on @glasshome/widget-sdk.`,
    },
  });
});

test("a peer or plain dependency on the SDK counts", () => {
  for (const section of ["dependencies", "peerDependencies"]) {
    const dir = tempDirWith({
      "package.json": JSON.stringify({ [section]: { "@glasshome/widget-sdk": "^2.0.0" } }),
    });
    expect(findProject(dir)).toEqual({ ok: true, root: dir });
  }
});

test("the scope is the part of a scoped package name before the slash", () => {
  expect(scopeOf("@ada/widgets")).toBe("ada");
  expect(scopeOf("widgets")).toBeNull();
});

test("the install root is the nearest ancestor that declares workspaces", () => {
  const root = tempDirWith({
    "package.json": JSON.stringify({ workspaces: ["apps/*"] }),
    "apps/w/package.json": JSON.stringify({ name: "w" }),
  });
  expect(findInstallRoot(join(root, "apps/w"))).toEqual({ root, workspace: true });
});

test("a lone project installs at itself", () => {
  const root = tempDirWith({ "package.json": JSON.stringify({ name: "w" }), "src/a.ts": "" });
  expect(findInstallRoot(join(root, "src"))).toEqual({ root, workspace: false });
});
