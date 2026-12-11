import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { exitCode } from "../cli/report";
import { SCAFFOLD_PINS } from "../scaffold/render";
import { gitCopy, runCopy, treeText } from "../../test-fixtures/run-copy";
import { RERUN_LINE, runUpgrade, sdkDependencySection, type UpgradeDeps } from "./run";
import { UPGRADE_LINE } from "../cli/names";

const calls: string[] = [];
const deps: UpgradeDeps = {
  install: async (root) => (calls.push(`install ${root}`), { ok: true, stderr: "" }),
  build: async (root) => (calls.push(`build ${root}`), { items: [] }),
  sdkPackage: async () => null,
};

function writeJsonAndCommit(dir: string, path: string, json: unknown): void {
  writeFileSync(join(dir, path), JSON.stringify(json));
  const git = (...args: string[]) =>
    Bun.spawnSync(
      ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir },
    );
  git("add", path);
  git("commit", "-q", "-m", "change");
}

test("a dirty tree refuses before any rule runs", async () => {
  const dir = gitCopy("zod-config");
  appendFileSync(join(dir, "src/old/index.tsx"), "\n");
  const result = await runUpgrade(dir, {}, deps);
  expect(result.refusal).toEqual({
    code: "dirty_tree",
    message:
      "src/old/index.tsx has uncommitted changes. upgrade rewrites files in place; commit first so git checkout . undoes it.",
    next: 'git commit -am "before SDK 2"',
  });
  expect(exitCode(result)).toBe(1);
});

test("outside git it refuses; --allow-dirty runs anyway", async () => {
  expect((await runUpgrade(runCopy("zod-config"), {}, deps)).refusal?.code).toBe("not_a_repo");
  expect(
    (await runUpgrade(runCopy("zod-config"), { allowDirty: true }, deps)).refusal,
  ).toBeUndefined();
});

test("SDK 0.x and a --to outside major 2 refuse", async () => {
  const dir = gitCopy("zod-config");
  writeJsonAndCommit(dir, "package.json", {
    name: "z",
    devDependencies: { "@glasshome/widget-sdk": "^0.9.0" },
  });
  expect((await runUpgrade(dir, {}, deps)).refusal).toEqual({
    code: "sdk_too_old",
    message:
      "This project builds with @glasshome/widget-sdk 0.9. Move it to SDK 1 with widget-cli 0.23 first.",
    next: "bunx @glasshome/widget-cli@0.23 upgrade",
  });
  expect((await runUpgrade(gitCopy("zod-config"), { to: "3.0.0" }, deps)).refusal).toEqual({
    code: "to_wrong_major",
    message: "--to 3.0.0 is not an SDK 2 version.",
    next: "bunx @glasshome/widget-cli@1 upgrade",
  });
});

test("a --to the registry cannot read refuses", async () => {
  expect((await runUpgrade(gitCopy("zod-config"), { to: "2.99.0" }, deps)).refusal?.code).toBe(
    "registry_unreachable",
  );
});

test("rules, then install at the install root, then build", async () => {
  const dir = gitCopy("zod-config");
  calls.length = 0;
  const result = await runUpgrade(dir, {}, deps);
  expect(calls).toEqual([`install ${dir}`, `build ${dir}`]);
  expect(result.summary).toMatchObject({ widgets: 1, done: 3, check: 0, fix: 0, already: false });
  expect(exitCode(result)).toBe(0);
});

test("a run with nothing to rewrite skips install and still builds", async () => {
  const dir = gitCopy("scoped-widget");
  calls.length = 0;
  const result = await runUpgrade(dir, {}, deps);
  expect(calls).toEqual([`build ${dir}`]);
  expect(result.summary.already).toBe(true);
});

test("--dry writes nothing, installs nothing and returns the diff", async () => {
  const dir = gitCopy("zod-config");
  const before = treeText(dir);
  calls.length = 0;
  const result = await runUpgrade(dir, { dry: true }, deps);
  expect(treeText(dir)).toEqual(before);
  expect(calls).toEqual([]);
  expect(result.diff).toContain("diff --git a/src/old/index.tsx b/src/old/index.tsx");
});

test("a failed install refuses and says the rewrites stay", async () => {
  const result = await runUpgrade(
    gitCopy("zod-config"),
    {},
    { ...deps, install: async () => ({ ok: false, stderr: "404 @glasshome/widget-sdk@9.9.9" }) },
  );
  expect(result.refusal).toEqual({
    code: "install_failed",
    message:
      "bun install failed: 404 @glasshome/widget-sdk@9.9.9. The rewrites stay; git checkout . undoes them.",
    next: "Fix the cause above, then run bun widget upgrade --allow-dirty",
  });
});

function installSdk(dir: string, version: string, declared: string): void {
  const sdk = join(dir, "node_modules/@glasshome/widget-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({ name: "@glasshome/widget-sdk", version }),
  );
  writeFileSync(join(dir, ".gitignore"), "node_modules\n");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "z",
      workspaces: [],
      devDependencies: { "@glasshome/widget-sdk": declared },
    }),
  );
  Bun.spawnSync(["git", "add", ".gitignore", "package.json"], { cwd: dir });
  Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "sdk"], {
    cwd: dir,
  });
}

test("a project whose package.json stays on SDK 1 refuses instead of reporting success", async () => {
  const dir = gitCopy("one-widget");
  writeJsonAndCommit(dir, "package.json", {
    name: "z",
    devDependencies: { "@glasshome/widget-sdk": "^1.36.1" },
  });
  calls.length = 0;
  const result = await runUpgrade(
    dir,
    {},
    { ...deps, pins: { "@glasshome/widget-sdk": "1.36.1" } },
  );
  expect(result.refusal?.code).toBe("sdk_not_moved");
  expect(result.refusal?.next).toContain("^2");
  expect(calls).toEqual([]);
  expect(exitCode(result)).toBe(1);
});

test("an installed SDK of another major than package.json installs even with no rewrite", async () => {
  const dir = gitCopy("one-widget");
  installSdk(dir, "1.36.1", "^2.0.0");
  calls.length = 0;
  await runUpgrade(dir, {}, deps);
  expect(calls).toEqual([`install ${dir}`, `build ${dir}`]);
});

test("a retry after a failed install is told the dirty files are its own", async () => {
  const dir = gitCopy("zod-config");
  installSdk(dir, "1.36.1", "^2.0.0");
  appendFileSync(join(dir, "src/old/index.tsx"), "\n");
  const result = await runUpgrade(dir, {}, deps);
  expect(result.refusal?.code).toBe("dirty_tree");
  expect(result.refusal?.message).toContain(
    "a previous upgrade run left these changes: re-run with --allow-dirty to continue",
  );
  expect(result.refusal?.next).toBe("bun widget upgrade --allow-dirty");
});

test("a git-ignored project folder is named as such and never told to git init", async () => {
  const refusal = (await runUpgrade(runCopy("zod-config"), {}, deps)).refusal;
  expect(refusal?.code).toBe("not_a_repo");
  expect(refusal?.message).toContain("ignored by git");
  expect(refusal?.next).toBe("bun widget upgrade --allow-dirty");
});

test("a malformed package.json refuses with a code", async () => {
  const dir = gitCopy("one-widget");
  writeFileSync(join(dir, "package.json"), "{ nope");
  const result = await runUpgrade(dir, {}, deps);
  expect(result.refusal?.code).toBe("not_a_project");
});

test("a build refusal is the run's refusal", async () => {
  const refusal = { code: "build_failed" as const, message: "boom" };
  const result = await runUpgrade(
    gitCopy("one-widget"),
    {},
    { ...deps, build: async () => ({ refusal, items: [] }) },
  );
  expect(result.refusal).toEqual(refusal);
  expect(result.build).toMatchObject({ ok: false });
});

test("finds the SDK in whichever section declares it", () => {
  expect(sdkDependencySection({ peerDependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
    "peerDependencies",
  );
  expect(sdkDependencySection({ devDependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
    "devDependencies",
  );
  expect(sdkDependencySection({ dependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
    "dependencies",
  );
});

test("returns null when the SDK is not declared", () => {
  expect(sdkDependencySection({ dependencies: { zod: "^4" } })).toBeNull();
});

test("a project on SDK 1 moves to the target range and passes the SDK 2 check", async () => {
  const dir = gitCopy("one-widget");
  writeJsonAndCommit(dir, "package.json", {
    name: "z",
    workspaces: [],
    peerDependencies: { "@glasshome/widget-sdk": "^1.36.1", "solid-js": "^1.9.11" },
  });
  const pins = { solid: "2.0.3", web: "2.0.3", typescript: "7.0.2" };
  calls.length = 0;
  const result = await runUpgrade(dir, { to: "^2.0.0" }, { ...deps, sdkPackage: async () => pins });
  expect(result.refusal).toBeUndefined();
  expect(calls).toEqual([`install ${dir}`, `build ${dir}`]);
  expect(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).devDependencies).toEqual({
    "@glasshome/widget-sdk": "^2.0.0",
    "@solidjs/web": "2.0.3",
    "solid-js": "2.0.3",
  });
});

test("a bare upgrade writes the scaffold's SDK range into package.json", async () => {
  const dir = gitCopy("one-widget");
  writeJsonAndCommit(dir, "package.json", {
    name: "z",
    devDependencies: { "@glasshome/widget-sdk": "^1.0.0" },
  });
  await runUpgrade(dir, {}, deps);
  const written = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  expect(written.devDependencies["@glasshome/widget-sdk"]).toBe(
    SCAFFOLD_PINS["@glasshome/widget-sdk"],
  );
});

test("sdk_not_moved names the guide's own upgrade command for the rerun", () => {
  expect(RERUN_LINE).toBe(`${UPGRADE_LINE} --allow-dirty`);
});
