import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";

const FIXTURES = join(import.meta.dir, "fixtures");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function rewrite(id: RuleId, files: Record<string, string> | string) {
  const dir = mkdtempSync(join(tmpdir(), "data-rules-"));
  dirs.push(dir);
  const tree = typeof files === "string" ? { "src/w/index.tsx": files } : files;
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const run = await runRules(dir, { only: [id] });
  const read = (path: string) => readFileSync(join(dir, path), "utf8");
  return {
    read,
    text: read("src/w/index.tsx"),
    hits: run.hits.map(({ status, line }) => `${status}:${line}`),
  };
}

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;
const SDK = '"@glasshome/widget-sdk"';

test("C-store lists a selector it cannot map and a hassUrl read it cannot rewrite", async () => {
  const { text, hits } = await rewrite(
    "C-store",
    lines(
      `import { state, useStore } from ${SDK};`,
      "export function W(props) {",
      "  const hass = useStore((s) => s.hass);",
      "  const long = () => `${state.hassUrl}/api/${props.id}/x`;",
      "  const chained = () => state.hassUrl + props.a + props.b;",
      "  return <b>{String(hass())}{long()}{chained()}</b>;",
      "}",
    ),
  );
  expect(text).toContain("useStore((s) => s.hass)");
  expect(text).toContain("state.hassUrl + props.a + props.b");
  expect(hits).toEqual(["fix:3", "fix:4", "fix:5"]);
});

test("C-store turns a template with a fixed path into a mediaUrl call", async () => {
  const { text } = await rewrite(
    "C-store",
    lines(
      `import { state } from ${SDK};`,
      "export function W() {",
      "  const url = () => `${state.hassUrl}/local/a.png`;",
      "  return <img src={url()} />;",
      "}",
    ),
  );
  expect(text).toContain('const url = () => hass.mediaUrl("/local/a.png");');
});

test("C-history leaves a track without its untrack where it stands and reads the window of the read", async () => {
  const { text, hits } = await rewrite(
    "C-history",
    lines(
      `import { trackEntityHistory, useEntityHistory } from ${SDK};`,
      "export function W(props) {",
      "  trackEntityHistory(props.id, {});",
      "  const h = useEntityHistory(props.id, { startTime: props.from });",
      "  return <b>{String(h())}</b>;",
      "}",
    ),
  );
  expect(text).toContain("trackEntityHistory(props.id, {});");
  expect(text).toContain("useHistory(() => props.id, { startTime: props.from })");
  expect(hits).toEqual(["fix:3", "done:4"]);
});

test("C-history lists statistics whose options are not an object literal", async () => {
  const { text, hits } = await rewrite(
    "C-history",
    lines(
      `import { useEntityStatistics } from ${SDK};`,
      "export function W(props) {",
      "  const s = useEntityStatistics(props.id, props.options);",
      "  return <b>{String(s())}</b>;",
      "}",
    ),
  );
  expect(text).toContain("useHistory(() => props.id, props.options)");
  expect(hits).toEqual(["check:3"]);
});

test("C-entity-target leaves an accessor and an untyped name", async () => {
  const source = lines(
    `import { useEntity } from ${SDK};`,
    "declare const target: any;",
    "export function W(props) {",
    "  const a = useEntity(target);",
    "  const b = useEntity(() => props.id);",
    "  return <b>{String(a())}{String(b())}</b>;",
    "}",
  );
  const { text } = await rewrite("C-entity-target", source);
  expect(text).toBe(source);
});

test("C-hass-config-keys drops a config binding once every read of it moved", async () => {
  const { text, hits } = await rewrite(
    "C-hass-config-keys",
    lines(
      `import { useHassConfig } from ${SDK};`,
      "export function W(props) {",
      "  const config = useHassConfig();",
      "  return <b>{config()?.currency}{config()?.country}</b>;",
      "}",
    ),
  );
  expect(text).not.toContain("useHassConfig");
  expect(text).toContain("home().currency");
  expect(hits).toEqual(["done:4", "done:4"]);
});

test("C-hass-config-keys keeps a config binding something else still reads", async () => {
  const { text } = await rewrite(
    "C-hass-config-keys",
    lines(
      `import { useHassConfig } from ${SDK};`,
      "export function W(props) {",
      "  const config = useHassConfig();",
      "  return <b>{config()?.currency}{String(config())}</b>;",
      "}",
    ),
  );
  expect(text).toContain("const config = useHassConfig();");
});

test("C-home-connection keeps the connection when another member is read", async () => {
  const { text } = await rewrite(
    "C-home-connection",
    lines(
      `import { useConnection } from ${SDK};`,
      "export function W(props) {",
      "  const conn = useConnection();",
      "  return <b>{String(conn.isConnected())}{String(conn.reconnect)}</b>;",
      "}",
    ),
  );
  expect(text).toContain("const conn = useConnection();");
  expect(text).toContain('home().connection === "connected"');
});

test("C-home-area leaves an argument it cannot read as an id", async () => {
  const source = lines(
    `import { useArea } from ${SDK};`,
    "declare const unknownId: any;",
    "export function W(props) {",
    "  const a = useArea(unknownId);",
    "  return <b>{String(a())}</b>;",
    "}",
  );
  const { text } = await rewrite("C-home-area", source);
  expect(text).toBe(source);
});

test("C-entity-field-by-kind lists a key that is no kind", async () => {
  const { text, hits } = await rewrite(
    "C-entity-field-by-kind",
    lines(
      `import { byDomain } from ${SDK};`,
      "export function W() {",
      "  const suns = () => byDomain().persistent_notification;",
      "  return <b>{String(suns())}</b>;",
      "}",
    ),
  );
  expect(text).toContain("byDomain().persistent_notification");
  expect(hits).toEqual(["fix:3"]);
});

test("C-image-src builds a preset value from a name it cannot read", async () => {
  const { text } = await rewrite(
    "C-image-src",
    lines(
      `import { presetValue } from ${SDK};`,
      "export const pick = (name: string) => presetValue(name);",
    ),
  );
  expect(text).toContain("`preset:${name}`");
});

test("C-call-service says a read of data is no service call to grant", async () => {
  const { hits } = await rewrite(
    "C-call-service",
    lines(
      `import { useWidgetContext } from ${SDK};`,
      "export function W(props) {",
      "  const ctx = useWidgetContext();",
      '  const go = () => ctx.callService("weather", "get_forecasts", {}, { entity_id: props.id });',
      "  return <b onClick={go} />;",
      "}",
    ),
  );
  expect(hits).toEqual(["check:5"]);
});

test("C-daylight-fields rewrites isNight and leaves elevation of something else alone", async () => {
  const { text } = await rewrite(
    "C-daylight-fields",
    lines(
      "declare function sun(): { elevation: number };",
      "declare function sky(): { isNight: boolean };",
      "export const e = () => sun().elevation;",
      "export const n = () => sky().isNight;",
    ),
  );
  expect(text).toContain("sun().elevation");
  expect(text).toContain('sky().phase === "night"');
});

test("the whole rule set moves SDK 1 data reads and a second run leaves them alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "data-rules-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src/w"), { recursive: true });
  writeFileSync(
    join(dir, "src/w/index.tsx"),
    lines(
      `import { byDomain, state, useArea, useConnection, useCurrency, useDaylight, useEntity, useEntityHistory, useHassConfig, mediaUrl } from ${SDK};`,
      "export default function W(props) {",
      "  const lamp = useEntity(props.config.lamp);",
      "  const h = useEntityHistory(props.config.lamp);",
      "  const area = useArea(() => props.config.area);",
      "  const conn = useConnection();",
      "  const sky = useDaylight();",
      "  const currency = useCurrency();",
      "  const lights = () => byDomain().light ?? [];",
      "  const zone = () => useHassConfig()()?.time_zone;",
      "  const rooms = () => Object.values(state.areas);",
      "  return <img src={mediaUrl(props.config.image)} data-x={`${lamp()}${h()}${area()}${conn.isConnected()}${sky().isNight}${currency()}${lights()}${zone()}${rooms()}`} />;",
      "}",
    ),
  );
  await runRules(dir);
  const first = readFileSync(join(dir, "src/w/index.tsx"), "utf8");
  expect(first).toContain("useHome");
  expect(first).not.toContain("useConnection");
  expect(first).not.toContain("byDomain");
  expect((await runRules(dir)).edits).toBe(0);
});

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;
const OWN =
  /^C-(home-|store|history|forecasts|entity-target|hass-|media-url|image-src|temperature-unit|entity-field|daylight-fields|call-service)/;

for (const rule of UPGRADE_RULES.filter((r) => OWN.test(r.id))) {
  test(`${rule.id} emits exactly the status its kind ${rule.kind} names`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBe(KIND_RANK[rule.kind]);
  });
}
