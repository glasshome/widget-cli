import { expect, test } from "bun:test";
import { createManualClock } from "@glasshome/widget-contract/clock";
import { cliNudge, latestVersion, sdkNudge } from "./version";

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

test("the SDK nudge names the upgrade command across a major and the plain update inside one", () => {
  const latest = { cli: "1.0.0", sdk: "2.1.0" };
  expect(sdkNudge("^1.36.0", latest)).toBe(
    "Widget SDK 2 is out (2.1.0). Move this project to it: bunx @glasshome/widget-cli@1 upgrade",
  );
  expect(sdkNudge("^2.0.0", latest)).toBe(
    "A newer widget SDK is available (2.0.0 → 2.1.0). Update:  bun widget upgrade",
  );
  expect(sdkNudge("^2.1.0", latest)).toBeNull();
  expect(sdkNudge("^1.0.0", { cli: null, sdk: null })).toBeNull();
});

test("the CLI nudge stays inside the running major and names the project install", () => {
  expect(cliNudge("1.0.0", "1.2.0")).toBe(
    "A newer widget CLI is available (1.0.0 → 1.2.0). Update:  bun add -d @glasshome/widget-cli@1.2.0",
  );
  expect(cliNudge("0.23.1", "1.0.0")).toBeNull();
  expect(cliNudge("1.2.0", "1.2.0")).toBeNull();
  expect(cliNudge("1.0.0", null)).toBeNull();
});
