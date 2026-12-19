import { expect, test } from "bun:test";
import { BUILD_RULES } from "./rules";

test("each rule's doc anchor is its id lowercased on the widget-cli page", () => {
  for (const [id, rule] of Object.entries(BUILD_RULES)) {
    expect(rule.doc).toBe(`https://glasshome.app/md/widgets/widget-cli#${id.toLowerCase()}`);
  }
});
