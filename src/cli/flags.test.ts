import { expect, test } from "bun:test";
import { requireFlag } from "./flags";

test("a flag a script left out refuses, and a terminal or a value does not", () => {
  expect(requireFlag("--bump", undefined, false)).toEqual({
    code: "missing_flag_no_tty",
    message: "--bump is required when stdin is not a terminal.",
  });
  expect(requireFlag("--bump", undefined, true)).toBeNull();
  expect(requireFlag("--bump", "patch", false)).toBeNull();
});
