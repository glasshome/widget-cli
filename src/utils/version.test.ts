import { expect, test } from "bun:test";
import { createManualClock } from "@glasshome/widget-contract/clock";
import { latestVersion } from "./version";

test("a version check that never answers gives up after 2000 ms", async () => {
  const clock = createManualClock();
  const pending = latestVersion(clock, () => new Promise(() => {}));
  await clock.advance(2000);
  expect(await pending).toBeNull();
});

test("a version check that answers returns the version", async () => {
  expect(await latestVersion(createManualClock(), async () => "1.2.3")).toBe("1.2.3");
});

test("a version check that fails returns null", async () => {
  const failing = async () => {
    throw new Error("offline");
  };
  expect(await latestVersion(createManualClock(), failing)).toBeNull();
});
