import { expect, test } from "bun:test";
import { distTag } from "./dist-tag";

test("a prerelease publishes on next", () => {
  expect(distTag("1.0.0-rc.1")).toBe("next");
});

test("a stable release takes the default tag", () => {
  expect(distTag("1.0.0")).toBeNull();
});

test("the script prints next for a prerelease and nothing for a stable", () => {
  const run = (version: string) =>
    Bun.spawnSync(["bun", `${import.meta.dir}/dist-tag.ts`, version])
      .stdout.toString()
      .trim();
  expect(run("1.0.0-rc.1")).toBe("next");
  expect(run("1.0.0")).toBe("");
});
