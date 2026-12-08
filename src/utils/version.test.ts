import { expect, test } from "bun:test";
import { cliNudge, sdkNudge } from "./version";

test("an SDK 1 project is pointed at the CLI 1 upgrade once CLI 1 is out", () => {
  expect(sdkNudge("^1.36.0", { cli: "1.0.0", sdk: "2.0.0" })).toBe(
    "Widget SDK 2 is out (2.0.0). Move this project to it: bunx @glasshome/widget-cli@1 upgrade",
  );
});

test("an SDK 1 project is pointed at the docs while CLI 1 is unreleased", () => {
  expect(sdkNudge("^1.36.0", { cli: "0.23.2", sdk: "2.0.0" })).toBe(
    "Widget SDK 2 is out (2.0.0). Moving to it changes your widget code: https://glasshome.app/docs/widgets/widget-sdk-2-0",
  );
});

test("a project on the latest SDK gets no nudge", () => {
  expect(sdkNudge("^1.36.1", { cli: "0.23.2", sdk: "1.36.1" })).toBeNull();
});

test("a CLI below 1 is told SDK 2 projects need CLI 1", () => {
  expect(cliNudge("0.23.2", "1.0.0")).toBe(
    "widget-cli 1 builds SDK 2 projects only; this project stays on 0.23. To move it to SDK 2: bunx @glasshome/widget-cli@1 upgrade",
  );
});

test("a newer CLI in the same major is a plain project update", () => {
  expect(cliNudge("0.23.1", "0.23.2")).toBe(
    "widget-cli 0.23.2 is available. Update: bun add -d @glasshome/widget-cli@0.23.2",
  );
});

test("a current CLI gets no nudge", () => {
  expect(cliNudge("0.23.2", "0.23.2")).toBeNull();
});
