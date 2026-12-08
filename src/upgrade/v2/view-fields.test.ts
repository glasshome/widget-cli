import { expect, test } from "bun:test";
import { VIEW_FIELDS } from "./view-kit";

const ROWS = Object.entries(VIEW_FIELDS) as [
  string,
  (typeof VIEW_FIELDS)[keyof typeof VIEW_FIELDS],
][];

test("a kind-prefixed key names a kind its row serves", () => {
  for (const [key, row] of ROWS) {
    const [kind, attribute] = key.split(":");
    if (attribute === undefined) continue;
    expect("kinds" in row ? (row.kinds as readonly string[]) : []).toContain(kind);
  }
});

test("only the two scaled attributes carry a scale, and only object fields carry a part", () => {
  expect(ROWS.filter(([, row]) => "scale" in row).map(([key]) => key)).toEqual([
    "brightness",
    "volume_level",
  ]);
  const objects = new Set(["media", "wind", "pressure", "visibility"]);
  for (const [, row] of ROWS) if ("part" in row) expect(objects.has(row.field)).toBe(true);
});

test("media_position_updated_at has no row", () => {
  expect(Object.keys(VIEW_FIELDS)).not.toContain("media_position_updated_at");
});
