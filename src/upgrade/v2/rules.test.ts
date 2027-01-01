import { expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Project } from "ts-morph";
import { DEFAULT_TSCONFIG, fixtureRun, gitCopy, treeText } from "../../../test-fixtures/run-copy";
import { ruleDoc, UPGRADE_RULES } from "../rules";
import { addOwnFiles, applyRules, type RuleImpl, type RulesOptions, runRules } from "./engine";
import { siteHit } from "./ast";

const FIXTURES = join(import.meta.dir, "fixtures");
const ids = readdirSync(FIXTURES);
let kept: Project | undefined;

/** runRules on one project kept for the file, since loading the libraries is nearly all of a run on a fixture. */
async function runFixture(root: string, options: RulesOptions = {}) {
  const tsConfigFilePath = join(root, "tsconfig.json");
  if (readFileSync(tsConfigFilePath, "utf8") !== DEFAULT_TSCONFIG) return runRules(root, options);
  const project = (kept ??= new Project({ tsConfigFilePath, skipAddingFilesFromTsConfig: true }));
  addOwnFiles(project, root);
  try {
    return await runRules(root, { ...options, project });
  } finally {
    for (const file of project.getSourceFiles()) {
      if (file.getFilePath().startsWith(`${root}/`)) file.forget();
    }
  }
}

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;
// These fixtures show no site of the rule's strongest status.
const mayStayBelowKind = (rule: (typeof UPGRADE_RULES)[number]) =>
  rule.family === "S2" || rule.id === "P-manifest";

test("every fixture names a rule and every rule has a fixture", () => {
  expect(
    ids
      .filter((id) => !UPGRADE_RULES.some((r) => r.id === id))
      .map((id) => `fixture ${id} has no rule`),
  ).toEqual([]);
  expect(
    UPGRADE_RULES.filter((r) => !ids.includes(r.id)).map((r) => `rule ${r.id} has no fixture`),
  ).toEqual([]);
});

test("ids are unique and link one anchor each", () => {
  expect(new Set(UPGRADE_RULES.map((r) => r.id)).size).toBe(UPGRADE_RULES.length);
  expect(ruleDoc("SDK-config")).toBe("https://glasshome.app/md/widgets/widget-sdk-2-0#sdk-config");
});

test("gitCopy commits every file in the copy's own repository", () => {
  const dir = gitCopy("one-widget");
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dir })
      .stdout.toString()
      .trim();
  expect(git("rev-parse", "--show-toplevel")).toBe(dir);
  expect(git("status", "--porcelain")).toBe("");
  expect(git("rev-list", "--count", "HEAD")).toBe("1");
});

for (const rule of UPGRADE_RULES) {
  const { id } = rule;
  test(`${id}: before becomes after, the listed lines match, the statuses fit its kind, a second run edits nothing`, async () => {
    const dir = fixtureRun(join(FIXTURES, id, "before"));
    const first = await runFixture(dir, { only: [id] });
    expect(treeText(dir)).toEqual(treeText(join(FIXTURES, id, "after")));
    expect(
      first.hits
        .filter((h) => h.status !== "done")
        .map(({ status, file, line }) => ({ status, file, line })),
    ).toEqual(JSON.parse(readFileSync(join(FIXTURES, id, "items.json"), "utf8")));
    const top = Math.max(-1, ...first.hits.map((h) => RANK[h.status]));
    if (mayStayBelowKind(rule)) expect(top).toBeLessThanOrEqual(KIND_RANK[rule.kind]);
    else expect(top).toBe(KIND_RANK[rule.kind]);
    const second = await runFixture(dir, { only: [id] });
    expect(second.edits).toBe(0);
    expect(second.hits).toEqual(first.hits.filter((h) => h.status === "fix"));
  });
}

for (const id of ids) {
  test(`${id}: the whole rule set run twice edits nothing the second time`, async () => {
    const dir = fixtureRun(join(FIXTURES, id, "before"));
    await runFixture(dir);
    expect((await runFixture(dir)).edits).toBe(0);
  });
}

test("dry mode writes nothing and reports what a real run writes", async () => {
  const before = join(FIXTURES, "SDK-config", "before");
  const dry = fixtureRun(before);
  const real = fixtureRun(before);
  const untouched = treeText(dry);
  const dryRun = await runRules(dry, { dry: true });
  const realRun = await runRules(real);
  expect(treeText(dry)).toEqual(untouched);
  expect(Object.keys(dryRun.written)).toEqual(["src/w/index.tsx"]);
  expect(dryRun.written).toEqual(realRun.written);
  expect(dryRun.hits).toEqual(realRun.hits);
  expect(dryRun.edits).toBe(realRun.edits);
});

const step = (impl: RuleImpl) => ({ id: "SDK-config" as const, impl });
const SHIFTED = "const a = 1;\n\nexport const target = 2;\n";

test("a hit keeps its line after a later rule rewrites the whole file above it", async () => {
  const dir = fixtureRun(join(FIXTURES, "SDK-config", "before"));
  writeFileSync(join(dir, "src/w/index.tsx"), SHIFTED);
  const mark = step({
    source: (file, ctx) => [
      siteHit(ctx, file, "SDK-config", file.getVariableDeclarationOrThrow("target"), "check"),
    ],
  });
  const prepend = step({
    source: (file) => {
      file.replaceWithText(`// one\n// two\n${file.getFullText()}`);
      return [];
    },
  });
  const run = await applyRules(dir, [mark, prepend]);
  expect(run.hits.map((h) => h.line)).toEqual([5]);
});

test("a hit keeps its line after a later project rule writes the file", async () => {
  const dir = fixtureRun(join(FIXTURES, "SDK-config", "before"));
  writeFileSync(join(dir, "src/w/index.tsx"), SHIFTED);
  const mark = step({
    source: (file, ctx) => [
      siteHit(ctx, file, "SDK-config", file.getVariableDeclarationOrThrow("target"), "fix"),
    ],
  });
  const prepend = step({
    project: (root, ctx) => {
      ctx.write("src/w/index.tsx", `// one\n${SHIFTED}`);
      return [];
    },
  });
  const run = await applyRules(dir, [mark, prepend]);
  expect(run.hits.map((h) => h.line)).toEqual([4]);
});

test("a project rule writing the same text again edits nothing", async () => {
  const dir = fixtureRun(join(FIXTURES, "SDK-config", "before"));
  const writer = step({
    project: (root, ctx) => {
      ctx.write("src/w/notes.txt", "x\n");
      ctx.write("src/w/index.tsx", readFileSync(join(root, "src/w/index.tsx"), "utf8"));
      return [];
    },
  });
  const first = await applyRules(dir, [writer]);
  expect(first.edits).toBe(1);
  expect((await applyRules(dir, [writer])).edits).toBe(0);
});

test("a hit on a line a later project rule deletes points at the line before it", async () => {
  const dir = fixtureRun(join(FIXTURES, "SDK-config", "before"));
  writeFileSync(
    join(dir, "src/w/index.tsx"),
    "const a = 1;\nconst gone = 2;\n\nexport const b = 3;\nexport const c = 4;\n",
  );
  const mark = step({
    source: (file, ctx) => [
      siteHit(ctx, file, "SDK-config", file.getVariableDeclarationOrThrow("gone"), "fix"),
    ],
  });
  const drop = step({
    project: (_root, ctx) => {
      ctx.write("src/w/index.tsx", "const a = 1;\n\nexport const b = 3;\nexport const c = 4;\n");
      return [];
    },
  });
  const run = await applyRules(dir, [mark, drop]);
  expect(run.hits.map((h) => h.line)).toEqual([1]);
});
