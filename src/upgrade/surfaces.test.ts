import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { runBuild } from "../build/run-build";
import { UPGRADE_LINE } from "../cli/names";
import { sdkMajorRefusal } from "../utils/widget-build";
import { writeAgentStubs } from "../utils/agent-guide";
import { sdkNudge } from "../utils/version";
import { runCopy } from "../../test-fixtures/run-copy";

test("the agent block names the command and Solid's primer", () => {
  const dir = runCopy("one-widget");
  writeAgentStubs(dir);
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  expect(agents).toContain(
    "On SDK 1? Run `bunx @glasshome/widget-cli@1 upgrade`, fix each `fix` line, run it again until it lists nothing.",
  );
  expect(agents).toContain("`node_modules/solid-js/skills/solid-2.0/SKILL.md`");
});

test("every refusal that meets SDK 1 code names UPGRADE_LINE", async () => {
  expect(sdkMajorRefusal(1)?.next).toBe(UPGRADE_LINE);
  const guard = await runBuild(runCopy("guard-solid1"));
  expect(guard.refusal?.message).toContain(UPGRADE_LINE);
  expect(sdkNudge("^1.36.0", { cli: "1.0.0", sdk: "2.0.0" })).toBe(
    `Widget SDK 2 is out (2.0.0). Move this project to it: ${UPGRADE_LINE}`,
  );
});
