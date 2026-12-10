import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";

const FIXTURES = join(import.meta.dir, "fixtures");
const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;
const WIDGET_RULES = new Set<string>([
  "C-widget-wrap",
  "C-widget-sheet",
  "C-sheet-absent",
  "C-widget-gestures",
  "C-slide-fill",
  "C-slide-pace",
  "C-gesture-shapes",
  "C-tile",
  "C-tone",
  "C-head-facts",
  "C-glyph",
  "C-active",
  "C-content",
  "C-empty-state",
  "C-debug-extras",
  "C-group-rows",
  "C-title-field",
  "C-confirm",
  "C-entity-command-options",
  "C-command",
  "C-service-shortcuts",
  "C-picture",
  "C-attribute-read",
  "C-view-fields",
  "C-registry-fields",
  "C-supported-features",
  "C-entity-field-live",
  "C-entity-field-reach",
  "C-view-kind",
  "C-entity-field-on",
  "C-entity-one",
  "C-translate-field",
  "C-hass-field",
  "C-opaque-ids",
  "C-hass-raw",
  "C-watch-shapes",
  "C-widget-props",
  "C-migrate-steps",
  "C-definition-reads",
  "C-sheet-parts",
  "C-section-rows",
  "C-choice",
  "C-action",
  "C-widget-css",
  "C-derived-grants",
  "C-name-folder",
  "C-messages",
  "C-default-size",
  "C-derived-example",
  "C-bare-keys",
  "C-example-ids",
  "P-pkg-scope",
  "C-grant-services",
]);

for (const rule of UPGRADE_RULES.filter((r) => WIDGET_RULES.has(r.id))) {
  test(`${rule.id} emits exactly the status its kind ${rule.kind} names`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBe(KIND_RANK[rule.kind]);
  });
}

test("C-service-shortcuts names each held site's command and run argument", async () => {
  const run = await runRules(fixtureRun(join(FIXTURES, "C-service-shortcuts", "before")), {
    only: ["C-service-shortcuts"],
  });
  const held = run.hits
    .filter((h) => h.status === "fix")
    .map((h) => `${h.file}:${h.line} ${h.message}`);
  const generic = (run: string) =>
    `The entity id is read inside the handler. Hoist useEntityCommand(target, command) into the component body, with the command its kind takes: power for a light or switch, press for a scene or script. Then call ${run}, or run() for press.`;
  expect(held).toEqual([
    `src/kinds/index.tsx:17 ${generic("run(true)")}`,
    `src/kinds/index.tsx:18 ${generic("run(false)")}`,
    `src/kinds/index.tsx:19 ${generic("run(!entity.value())")}`,
    `src/w/index.tsx:19 ${generic("run(false)")}`,
  ]);
});

test("C-service-shortcuts names the kind's own command when it knows the kind", async () => {
  const dir = fixtureRun(join(FIXTURES, "C-service-shortcuts", "before"));
  mkdirSync(join(dir, "src/press"), { recursive: true });
  writeFileSync(
    join(dir, "src/press/index.tsx"),
    [
      'import { defineWidget, field, useTurnOn, Widget } from "@glasshome/widget-sdk";',
      'const settings = { scene: field.entity("scene") };',
      "function Press(props) {",
      "  const turnOn = useTurnOn();",
      "  return <Widget><button onClick={() => turnOn(props.config.scene, {})}>a</button></Widget>;",
      "}",
      "export default defineWidget({ settings, component: Press });",
      "",
    ].join("\n"),
  );
  const run = await runRules(dir, { only: ["C-service-shortcuts"] });
  expect(run.hits.filter((h) => h.file === "src/press/index.tsx").map((h) => h.message)).toEqual([
    'The entity id is read inside the handler. Hoist useEntityCommand(target, "press") into the component body and call run().',
  ]);
});
