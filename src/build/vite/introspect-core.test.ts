import { describe, expect, test } from "bun:test";
import { conditionProblemsOf } from "./introspect-core";

const schema = { type: "object" };

function failing(code: string | undefined): () => Promise<never> {
  return () => Promise.reject(Object.assign(new Error("load failed"), { code }));
}

describe("conditionProblemsOf", () => {
  test("returns what the SDK's checker finds", async () => {
    const found = await conditionProblemsOf(schema, async () => ({
      conditionProblems: () => ['"a" shows when "nope", which names no setting'],
    }));
    expect(found).toEqual(['"a" shows when "nope", which names no setting']);
  });

  test("skips when the SDK has no testing entry", async () => {
    expect(await conditionProblemsOf(schema, failing("ERR_MODULE_NOT_FOUND"))).toEqual([]);
    expect(await conditionProblemsOf(schema, failing("ERR_PACKAGE_PATH_NOT_EXPORTED"))).toEqual([]);
  });

  test("skips when the entry carries no checker", async () => {
    expect(await conditionProblemsOf(schema, async () => ({}))).toEqual([]);
  });

  test("fails the build on any other load failure", async () => {
    await expect(conditionProblemsOf(schema, failing(undefined))).rejects.toThrow("load failed");
  });

  test("reads nothing for a widget without settings", async () => {
    expect(await conditionProblemsOf(null, failing(undefined))).toEqual([]);
  });
});
