import { expect, test } from "bun:test";
import { cli, gitCopy, runCopy } from "../../test-fixtures/run-copy";
import { BUILD_RULES } from "../build/rules";
import type { CommandResult } from "../cli/report";
import { ruleDoc } from "./rules";
import { formatUpgradeHead, formatUpgradeTail, toItems } from "./report";
import type { UpgradeResult } from "./run";

const result = {
  items: [],
  summary: { widgets: 3, files: 41, done: 118, rewritten: 37, check: 6, fix: 1, already: false },
  build: { ok: true, errors: 0, widgets: 3 },
} satisfies UpgradeResult;

test("the head counts what was rewritten and what is left", () => {
  expect(formatUpgradeHead(result)).toEqual([
    "SDK 2 migration: 3 widgets, 41 files",
    "",
    "done   118 rewrites in 37 files          review: git diff",
    "check    6 rewritten, read each line",
    "fix      1 not rewritten",
    "",
  ]);
  expect(
    formatUpgradeHead({
      ...result,
      summary: { ...result.summary, done: 0, check: 0, fix: 0, already: true },
    }),
  ).toEqual(["Already on SDK 2: nothing to rewrite."]);
});

test("the tail says what to do next", () => {
  expect(formatUpgradeTail(result)).toEqual([
    "",
    "build  ok  (bun widget build, 3 widgets)",
    "next   fix each line above, then run bun widget upgrade again",
  ]);
  expect(
    formatUpgradeTail({ ...result, summary: { ...result.summary, check: 0, fix: 0 } }),
  ).toEqual([
    "",
    "build  ok  (bun widget build, 3 widgets)",
    "next   bun widget publish --name <widget> --bump major",
  ]);
  expect(
    formatUpgradeTail({
      ...result,
      summary: { ...result.summary, check: 0, fix: 0 },
      build: { ok: false, errors: 2, widgets: 3 },
    }),
  ).toEqual([
    "",
    "build  failed  (2 errors, listed as fix)",
    "next   fix each line above, then run bun widget upgrade again",
  ]);
});

test("a refusal prints no head or tail", () => {
  const refused = { ...result, refusal: { code: "dirty_tree" as const, message: "x" } };
  expect([formatUpgradeHead(refused), formatUpgradeTail(refused)]).toEqual([[], []]);
});

test("hits and build findings become one list, a rule's line winning over the build's", () => {
  const hit = {
    rule: "SDK-config",
    file: "src/sensor/utils.ts",
    line: 1,
    status: "fix",
    message: "$RAW is gone in Solid 2.",
    fix: "Use snapshot(timeline) from solid-js.",
  } as const;
  expect(BUILD_RULES["CHECK-types"]).toBeDefined();
  expect(BUILD_RULES["LINT-locale-compare"]).toBeDefined();
  const build = {
    items: [
      {
        status: "error",
        file: "src/sensor/utils.ts",
        line: 1,
        rule: "CHECK-types",
        message: "TS2305",
      },
      {
        status: "error",
        file: "src/clock/index.tsx",
        line: 9,
        rule: "CHECK-types",
        message: "TS2322",
      },
      {
        status: "warn",
        file: "src/clock/index.css",
        line: 3,
        rule: "LINT-locale-compare",
        message: "--glass-tint",
      },
    ],
  } satisfies CommandResult;
  expect(toItems([hit, { ...hit, status: "done" }], build)).toEqual([
    {
      status: "fix",
      file: "src/sensor/utils.ts",
      line: 1,
      rule: "SDK-config",
      message: "$RAW is gone in Solid 2.",
      fix: "Use snapshot(timeline) from solid-js.",
      doc: ruleDoc("SDK-config"),
    },
    { ...build.items[1], status: "fix" },
    { ...build.items[2], status: "check" },
  ]);
});

test("--json prints summary, items and build", () => {
  const run = cli(gitCopy("zod-config"), ["upgrade", "--json", "--dry"]);
  expect(Object.keys(JSON.parse(run.stdout.toString())).sort()).toEqual([
    "build",
    "diff",
    "items",
    "summary",
  ]);
});

test("--dry says the build did not run", () => {
  const run = cli(gitCopy("zod-config"), ["upgrade", "--dry"]);
  expect(run.stdout.toString()).toContain("build  not run  (--dry)");
  const json = JSON.parse(
    cli(gitCopy("zod-config"), ["upgrade", "--dry", "--json"]).stdout.toString(),
  );
  expect(json.build).toEqual({ ran: false });
});

test("a run that edits nothing prints one JSON document on stdout", () => {
  const run = cli(gitCopy("scoped-widget"), ["upgrade", "--json"]);
  const json = JSON.parse(run.stdout.toString());
  expect(json.summary.already).toBe(true);
  expect(json.build.ran).toBeUndefined();
});

test("a refusal under --json is one JSON document and exit 1", () => {
  const run = cli(runCopy("zod-config"), ["upgrade", "--json"]);
  expect(run.exitCode).toBe(1);
  expect(JSON.parse(run.stdout.toString()).refusal.code).toBe("not_a_repo");
});

test("a build error is listed on a line only a check item names", () => {
  const build = {
    items: [
      {
        status: "error",
        file: "src/w/index.tsx",
        line: 4,
        rule: "CHECK-types",
        message: "TS2344",
        doc: "x",
      },
    ],
  } as unknown as CommandResult;
  const hit = (status: "check" | "fix") => ({
    rule: "C-dialog-settings" as const,
    file: "src/w/index.tsx",
    line: 4,
    status,
  });
  expect(toItems([hit("check")], build).map((item) => item.rule)).toEqual([
    "C-dialog-settings",
    "CHECK-types",
  ]);
  expect(toItems([hit("fix")], build).map((item) => item.rule)).toEqual(["C-dialog-settings"]);
});

test("a compiler error naming an import a fix line already lists folds into that line", () => {
  const error = (line: number, message: string) => ({
    status: "error" as const,
    file: "src/w/index.tsx",
    line,
    rule: "CHECK-types",
    message,
    doc: "x",
  });
  const build = {
    items: [
      error(
        1,
        "TS2305: Module '\"@glasshome/widget-sdk\"' has no exported member 'buildDebugData'.",
      ),
      error(1, "TS2305: Module '\"@glasshome/widget-sdk\"' has no exported member 'Slider'."),
      error(2, "TS2305: Module '\"@glasshome/other\"' has no exported member 'buildDebugData'."),
    ],
  } as unknown as CommandResult;
  const hit = { rule: "C-debug-extras" as const, file: "src/w/index.tsx", line: 9 };
  const folded = toItems([{ ...hit, status: "fix" }], build).map((item) => item.message);
  expect(folded).toHaveLength(3);
  expect(folded[1]).toContain("'Slider'");
  expect(folded[2]).toContain("@glasshome/other");
  expect(toItems([{ ...hit, status: "check" }], build)).toHaveLength(4);
});

test("a missing Widget part folds into the fix line of the rule that lists it", () => {
  const build = {
    items: [
      {
        status: "error",
        file: "src/w/index.tsx",
        line: 30,
        rule: "CHECK-types",
        message: "TS2339: Property 'Content' does not exist on type 'WidgetComponent'.",
        doc: "x",
      },
      {
        status: "error",
        file: "src/other/index.tsx",
        line: 30,
        rule: "CHECK-types",
        message: "TS2339: Property 'Content' does not exist on type 'WidgetComponent'.",
        doc: "x",
      },
    ],
  } as unknown as CommandResult;
  const hit = {
    rule: "C-content" as const,
    file: "src/w/index.tsx",
    line: 9,
    status: "fix" as const,
  };
  expect(toItems([hit], build).map((item) => item.file)).toEqual([
    "src/w/index.tsx",
    "src/other/index.tsx",
  ]);
});
