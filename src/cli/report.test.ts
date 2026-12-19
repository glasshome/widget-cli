import { describe, expect, test } from "bun:test";
import { UPGRADE_COMMAND, UPGRADE_LINE } from "./names";
import { exitCode, formatItem, formatRefusal } from "./report";

const item = {
  status: "check",
  file: "src/camera/create-player.ts",
  line: 207,
  rule: "S2-effect-split",
  message: "Split into compute and apply.",
  fix: "Read the signal in the compute step.",
  doc: "https://glasshome.app/md/widgets/widget-sdk-2-0#s2-effect-split",
} as const;

describe("report lines", () => {
  test("an item prints status, place and rule, then its lines indented", () => {
    expect(formatItem(item)).toBe(
      "check  src/camera/create-player.ts:207  S2-effect-split\n       Split into compute and apply.\n       Read the signal in the compute step.\n       https://glasshome.app/md/widgets/widget-sdk-2-0#s2-effect-split",
    );
  });

  test("an item without a line or fix prints the file and the message", () => {
    expect(formatItem({ status: "warn", file: "package.json", rule: "R", message: "m" })).toBe(
      "warn   package.json  R\n       m",
    );
  });

  test("a refusal prints its code and message", () => {
    expect(formatRefusal({ code: "not_a_project", message: "x" })).toBe("error  not_a_project  x");
  });

  test("a refusal's next step prints on its own line", () => {
    expect(formatRefusal({ code: "not_a_project", message: "x", next: "y" })).toBe(
      "error  not_a_project  x\n       y",
    );
  });
});

describe("exit status", () => {
  test("0 done, 2 a person must act on a check or fix item, 1 refused or failed", () => {
    expect(exitCode({ items: [] })).toBe(0);
    expect(exitCode({ items: [{ ...item, status: "check" }] })).toBe(2);
    expect(exitCode({ items: [{ ...item, status: "fix" }] })).toBe(2);
    expect(exitCode({ items: [{ ...item, status: "error" }] })).toBe(1);
    expect(exitCode({ refusal: { code: "not_a_project", message: "x" }, items: [] })).toBe(1);
  });

  test("a warning is listed and exits 0", () => {
    expect(exitCode({ items: [{ ...item, status: "warn" }] })).toBe(0);
  });

  test("an error outranks a check item", () => {
    expect(
      exitCode({
        items: [
          { ...item, status: "check" },
          { ...item, status: "error" },
        ],
      }),
    ).toBe(1);
  });
});

test("the upgrade line runs the upgrade command of CLI 1", () => {
  expect(UPGRADE_LINE).toBe(`bunx @glasshome/widget-cli@1 ${UPGRADE_COMMAND}`);
});
