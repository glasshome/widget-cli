import { expect, test } from "bun:test";
import { bunFloorVerdict } from "./bun-floor";

test("a Bun below the floor is refused", () => {
  expect(bunFloorVerdict("1.3.0", ">=1.4.4")).toEqual({
    kind: "refuse",
    code: "bun_too_old",
    next: "bun upgrade",
  });
});

test("a Bun at or above the floor passes", () => {
  expect(bunFloorVerdict("1.4.4", ">=1.4.4")).toEqual({ kind: "ok" });
  expect(bunFloorVerdict("1.5.0", ">=1.4.4")).toEqual({ kind: "ok" });
});

test("this package's own floor admits the Bun running its tests", () => {
  const pkg = require("../../package.json") as { engines: { bun: string } };
  expect(bunFloorVerdict(Bun.version, pkg.engines.bun)).toEqual({ kind: "ok" });
});
