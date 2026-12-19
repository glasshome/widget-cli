import { expect, test } from "bun:test";
import { hubRefusal } from "./hub-refusal";

test("migrate_step_required names the fields and the step above the last published version", () => {
  expect(
    hubRefusal(409, { code: "migrate_step_required", detail: "2 format:removed,units:type" }),
  ).toEqual({
    code: "migrate_step_required",
    message: "Saved homes cannot read the new settings: format (removed), units (type).",
    next: "Add migrate step 2 to defineWidget, one above the version you last published (1).",
  });
  expect(hubRefusal(409, { code: "migrate_step_required", detail: "4 format:removed" }).next).toBe(
    "Add migrate step 4 to defineWidget, one above the version you last published (3).",
  );
});

test("config_version_lowered names the number to go above", () => {
  expect(hubRefusal(409, { code: "config_version_lowered", detail: "3" })).toEqual({
    code: "config_version_lowered",
    message: "The Hub already holds migrate steps up to 3.",
    next: "Number the new migrate step above 3.",
  });
});

test("a repeat version names it", () => {
  expect(hubRefusal(409, { code: "already_published", detail: "1.0.0" })).toEqual({
    code: "already_published",
    message: "1.0.0 is already on the Hub.",
  });
});

test("another coded refusal carries the Hub's message, and a body with no code its status", () => {
  expect(hubRefusal(403, { code: "scope_not_allowed", message: "Not your scope" })).toEqual({
    code: "scope_not_allowed",
    message: "Not your scope",
  });
  expect(hubRefusal(502, "<html>")).toEqual({
    code: "hub_refused",
    message: "The Hub answered 502.",
  });
});

test("a migrate step refusal with no step in its detail still reads clean", () => {
  const refusal = hubRefusal(409, { code: "migrate_step_required", message: "Add a step" });
  expect(refusal.message).toBe("Add a step");
  expect(refusal.next).not.toContain("NaN");
  expect(refusal.next).not.toContain("-1");
});
