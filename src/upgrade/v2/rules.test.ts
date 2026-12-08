import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureRun, gitCopy, treeText } from "../../../test-fixtures/run-copy";
import { type RuleId, ruleDoc, UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";

const FIXTURES = join(import.meta.dir, "fixtures");
const ids = readdirSync(FIXTURES);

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

for (const id of ids) {
  test(`${id}: before becomes after, the listed lines match, a second run edits nothing`, async () => {
    const dir = fixtureRun(join(FIXTURES, id, "before"));
    const first = await runRules(dir, { only: [id as RuleId] });
    expect(treeText(dir)).toEqual(treeText(join(FIXTURES, id, "after")));
    expect(
      first.hits
        .filter((h) => h.status !== "done")
        .map(({ status, file, line }) => ({ status, file, line })),
    ).toEqual(JSON.parse(readFileSync(join(FIXTURES, id, "items.json"), "utf8")));
    const second = await runRules(dir, { only: [id as RuleId] });
    expect(second.edits).toBe(0);
    expect(second.hits).toEqual(first.hits.filter((h) => h.status === "fix"));
  });
}
