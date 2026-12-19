import { expect, test } from "bun:test";
import { shotInstant } from "./constraints";

test("--at beats the example's own time", () => {
  const cli = new Date("2026-06-15T21:00:00Z");
  expect(shotInstant(cli, "2026-06-21T23:00:00Z")).toEqual(cli);
});

test("the example's time beats the default", () => {
  expect(shotInstant(undefined, "2026-06-21T23:00:00Z")).toEqual(new Date("2026-06-21T23:00:00Z"));
});

test("with neither, a shot is at the default instant", () => {
  expect(shotInstant(undefined, undefined)).toEqual(new Date("2026-06-21T12:00:00Z"));
});
