import { expect, test } from "bun:test";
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
