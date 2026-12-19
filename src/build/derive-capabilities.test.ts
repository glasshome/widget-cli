import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCopy as copyFixture } from "../../test-fixtures/run-copy";
import type { CapabilityGrant } from "@glasshome/widget-contract";
import { exitCode } from "../cli/report";
import { renderScaffold } from "../scaffold/render";
import {
  commandCalls,
  deriveCapabilities,
  entityQueries,
  hassCalls,
  homeReads,
  sheetRows,
} from "./derive-capabilities";
import { runBuild } from "./run-build";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runCopy(name: string): string {
  const dir = copyFixture(name);
  made.push(dir);
  return dir;
}

function writeRun(files: Record<string, string>): string {
  const dir = runCopy("derive");
  rmSync(dir, { recursive: true, force: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const schema = {
  type: "object",
  properties: {
    lamp: { type: "array", domain: "light" },
    temps: { type: "array", domain: "sensor" },
    label: { type: "string" },
  },
};
const empty = { type: "object", properties: {} };
const at = { file: "src/porch/index.tsx", line: 9 };
const doc = "https://glasshome.app/md/widgets/widget-cli#cap-command-kind";

test("a control grant per command kind and a read grant per entity field", () => {
  expect(
    deriveCapabilities({
      schema,
      calls: [
        { field: "lamp", command: "power", ...at },
        { field: "lamp", command: "level", ...at },
      ],
      reads: [],
    }),
  ).toEqual({
    capabilities: [
      { domain: "light", access: "control" },
      { domain: "sensor", access: "read" },
    ],
    items: [],
  });
});

test("a read beside a wide control of its domain is omitted", () => {
  const authored: CapabilityGrant[] = [{ domain: "sensor", access: "control" }];
  expect(
    deriveCapabilities({ schema, calls: [], reads: [], authored: [...authored] }).capabilities,
  ).toEqual([
    { domain: "light", access: "read" },
    { domain: "sensor", access: "control" },
  ]);
});

test("a daylight read derives the sun read", () => {
  expect(deriveCapabilities({ schema: empty, calls: [], reads: ["daylight"] })).toEqual({
    capabilities: [{ domain: "sun", access: "read" }],
    items: [],
  });
});

const loose = { field: null, command: "press", file: "src/a/index.tsx", line: 4 };

test("a call that targets no entity setting warns and grants nothing", () => {
  expect(deriveCapabilities({ schema: empty, calls: [loose], reads: [] }).items).toEqual([
    {
      status: "warn",
      file: "src/a/index.tsx",
      line: 4,
      rule: "CAP-command-kind",
      message: "This press command targets no entity setting, so the build grants it nothing.",
      fix: "Target a field.entity setting, or add a control capability for button or scene.",
      doc,
    },
  ]);
});

test("an authored control grant of the command's kind stands for a loose call", () => {
  expect(
    deriveCapabilities({
      schema: empty,
      calls: [loose],
      reads: [],
      authored: [{ domain: "scene", access: "control" }],
    }),
  ).toEqual({ capabilities: [{ domain: "scene", access: "control" }], items: [] });
});

test("an authored entity narrowing stands in for the derived grant", () => {
  const narrowed: CapabilityGrant = {
    domain: "light",
    access: "control",
    entities: ["light.porch"],
  };
  expect(
    deriveCapabilities({
      schema,
      calls: [{ field: "lamp", command: "power", ...at }],
      reads: [],
      authored: [narrowed],
    }).capabilities,
  ).toEqual([narrowed, { domain: "light", access: "read" }, { domain: "sensor", access: "read" }]);
});

test("a command outside an authored services narrowing warns and widens nothing", () => {
  const onlyPower: CapabilityGrant = { domain: "light", access: "control", services: ["power"] };
  expect(
    deriveCapabilities({
      schema,
      calls: [{ field: "lamp", command: "level", ...at }],
      reads: [],
      authored: [onlyPower],
    }),
  ).toEqual({
    capabilities: [
      onlyPower,
      { domain: "light", access: "read" },
      { domain: "sensor", access: "read" },
    ],
    items: [
      {
        status: "warn",
        file: "src/porch/index.tsx",
        line: 9,
        rule: "CAP-command-kind",
        message: "level is outside this widget's light control grant (power).",
        fix: "Add level to the grant's services, or drop the services list.",
        doc,
      },
    ],
  });
});

test("a command the field's kind does not take warns", () => {
  const result = deriveCapabilities({
    schema,
    calls: [{ field: "lamp", command: "press", ...at }],
    reads: [],
  });
  expect(result.capabilities).toEqual([
    { domain: "light", access: "read" },
    { domain: "sensor", access: "read" },
  ]);
  expect(result.items.map((item) => item.message)).toEqual([
    "This press command does not run on light entities, so the build grants it nothing.",
  ]);
});

test("a command that is not a literal warns", () => {
  const result = deriveCapabilities({
    schema,
    calls: [{ field: "lamp", command: null, ...at }],
    reads: [],
  });
  expect(result.items.map((item) => item.rule)).toEqual(["CAP-command-kind"]);
  expect(result.capabilities.map((grant) => grant.access)).toEqual(["read", "read"]);
});

test("the taught idioms resolve to their field", () => {
  const porch = writeRun(renderScaffold({ name: "porch", description: "The porch light." }));
  expect(commandCalls(join(porch, "src/porch"))).toEqual([
    expect.objectContaining({ field: "entity", command: "power" }),
    expect.objectContaining({ field: "entity", command: "level" }),
  ]);
  const derive = runCopy("derive");
  expect(commandCalls(join(derive, "src/lamps"))).toEqual([
    expect.objectContaining({ field: "lamps", command: "effect" }),
  ]);
  expect(homeReads(join(derive, "src/sky"))).toEqual([
    expect.objectContaining({ field: "daylight", file: "src/sky/index.tsx" }),
  ]);
  expect(homeReads(join(derive, "src/porch"))).toEqual([]);
});

test("the Start porch gets its light control grant", async () => {
  const porch = writeRun(renderScaffold({ name: "porch", description: "The porch light." }));
  expect(exitCode(await runBuild(porch))).toBe(0);
  expect(readJson(join(porch, "dist/porch/manifest.json")).capabilities).toEqual([
    { domain: "light", access: "control" },
  ]);
});

test("the build writes derived capabilities", async () => {
  const dir = runCopy("derive");
  expect(exitCode(await runBuild(dir))).toBe(0);
  const manifest = (name: string) => readJson(join(dir, `dist/${name}/manifest.json`));
  expect(manifest("lamps").capabilities).toEqual([{ domain: "light", access: "control" }]);
  expect(manifest("sky").capabilities).toEqual([{ domain: "sun", access: "read" }]);
  expect(manifest("porch").capabilities ?? []).toEqual([]);
  expect(manifest("scripted").capabilities).toEqual([{ domain: "script", access: "control" }]);
  expect("needs" in manifest("scripted")).toBe(false);
});

test("an authored grant no setting or command uses warns", () => {
  const result = deriveCapabilities({
    schema,
    calls: [],
    reads: [],
    authored: [{ domain: "lock", access: "control" }],
    widgetFile: "src/idle/index.tsx",
  });
  expect(result.capabilities).toContainEqual({ domain: "lock", access: "control" });
  expect(result.items).toEqual([
    expect.objectContaining({
      status: "warn",
      rule: "CAP-unused-grant",
      file: "src/idle/index.tsx",
      message: "The lock control grant is not used by any setting or command in this widget.",
    }),
  ]);
});

test("a grant a field uses, or a widget with an unreadable call, does not warn", () => {
  expect(
    deriveCapabilities({
      schema,
      calls: [],
      reads: [],
      authored: [{ domain: "light", access: "read" }],
    }).items,
  ).toEqual([]);
  expect(
    deriveCapabilities({
      schema,
      calls: [],
      reads: [],
      authored: [{ domain: "weather", access: "read" }],
    }).items,
  ).toEqual([]);
  expect(
    deriveCapabilities({
      schema,
      calls: [{ field: null, command: null, ...at }],
      reads: [],
      authored: [{ domain: "lock", access: "control" }],
    }).items.map((item) => item.rule),
  ).toEqual(["CAP-command-kind"]);
});

test("callService with no control grant warns at the call", () => {
  const site = { file: "src/hasser/index.tsx", line: 7 };
  expect(deriveCapabilities({ schema: empty, calls: [], reads: [], hass: [site] }).items).toEqual([
    expect.objectContaining({ rule: "CAP-hass-grant", ...site }),
  ]);
  expect(
    deriveCapabilities({
      schema: empty,
      calls: [],
      reads: [],
      hass: [site],
      authored: [{ domain: "script", access: "control" }],
    }).items,
  ).toEqual([]);
});

test("a sheet scope warns when the settings hold entities of different kinds", () => {
  const result = deriveCapabilities({
    schema,
    calls: [{ field: "lamp", scope: true, command: "power", ...at }],
    reads: [],
  });
  expect(result.items.map((item) => item.rule)).toEqual(["CAP-command-kind"]);
  expect(result.capabilities).toContainEqual({ domain: "light", access: "control" });
});

test("hass call sites are found", () => {
  expect(hassCalls(join(runCopy("derive"), "src/hasser"))).toEqual([
    { file: "src/hasser/index.tsx", line: 7 },
  ]);
});

test("a call in a barrel the bundle drops grants nothing", async () => {
  const dir = runCopy("derive");
  expect(commandCalls(join(dir, "src/barrel"))).toEqual([]);
  const result = await runBuild(dir, { only: ["barrel"] });
  expect(exitCode(result)).toBe(0);
  expect(readJson(join(dir, "dist/barrel/manifest.json")).capabilities).toEqual([
    { domain: "light", access: "read" },
  ]);
});

test("the build reports the hass and unused-grant warnings", async () => {
  const dir = runCopy("derive");
  const result = await runBuild(dir);
  expect(result.items.map((item) => item.file)).not.toContain("src/rows/index.tsx");
  expect(result.items.map((item) => item.file)).not.toContain("src/literal/index.tsx");
  expect(result.items.map((item) => [item.rule, item.file])).toEqual(
    expect.arrayContaining([
      ["CAP-hass-grant", "src/hasser/index.tsx"],
      ["CAP-unused-grant", "src/idle/index.tsx"],
    ]),
  );
  expect(exitCode(result)).toBe(0);
});

test("sheet rows count as a control site", () => {
  const dir = runCopy("derive");
  expect(sheetRows(join(dir, "src/rows"))).toEqual([{ domains: [] }]);
  expect(sheetRows(join(dir, "src/literal"))).toEqual([{ domains: ["lock"] }]);
  const lock: CapabilityGrant[] = [{ domain: "lock", access: "control" }];
  const unused = (sheet: { domains: string[] }[]) =>
    deriveCapabilities({ schema: empty, calls: [], reads: [], authored: [...lock], sheet }).items;
  expect(unused([])).toHaveLength(1);
  expect(unused([{ domains: [] }])).toEqual([]);
  expect(unused([{ domains: ["lock"] }])).toEqual([]);
  expect(unused([{ domains: ["cover"] }])).toHaveLength(1);
});

const SHAPES_WIDGET = `import { defineWidget, field, useEntities, useEntity, useEntityCommand, Widget, type WidgetProps } from "@glasshome/widget-sdk";
import { createMemo } from "solid-js";
import { useThermostat } from "../common/use-thermostat";
import { Panel } from "./panel";
import { Colours } from "./colours";
const settings = { locks: field.entities("lock"), heat: field.entities("climate"), player: field.entities("media_player"), lamps: field.entities("light") };
function W(props: WidgetProps<typeof settings>) {
  const locks = useEntities(() => props.config.locks);
  const lock = useEntityCommand(() => locks().filter((e) => e.state !== "locked"), "locked");
  const heats = useEntities(() => props.config.heat);
  const heat = createMemo(() => heats()[0]);
  useThermostat(heat);
  const playerId = () => props.config.player[0] ?? "";
  const player = useEntity(playerId);
  const volume = useEntityCommand(player, "volume");
  return <Widget sheet={(scope) => <Colours lamps={scope()} />}><Panel entity={player()} /></Widget>;
}
export default defineWidget({ manifest: { icon: "mdi:x" }, settings, component: W });
`;

const SHAPES_PANEL = `import { type EntityView, useEntityCommand } from "@glasshome/widget-sdk";
export function Panel(props: { entity: EntityView | undefined }) {
  const target = () => props.entity;
  useEntityCommand(target, "seek");
  return null;
}
`;

const SHAPES_COLOURS = `import { type EntityView, useEntityCommand } from "@glasshome/widget-sdk";
export function Colours(props: { lamps: readonly EntityView[] }) {
  const targets = (can: (e: EntityView) => boolean) => () => {
    const anyOn = props.lamps.some((e) => e.state === "on");
    return props.lamps.filter((e) => can(e) && (!anyOn || e.state === "on"));
  };
  useEntityCommand(targets((e) => e.can.color === true), "color");
  return null;
}
`;

const SHAPES_THERMOSTAT = `import { type EntityView, useEntityCommand } from "@glasshome/widget-sdk";
export function useThermostat(entity: () => EntityView | undefined) {
  return useEntityCommand(entity, "setpoint");
}
`;

test("filtered targets, bound accessors, memos, helpers and component props reach their field", () => {
  const dir = writeRun({
    "src/w/index.tsx": SHAPES_WIDGET,
    "src/w/panel.tsx": SHAPES_PANEL,
    "src/w/colours.tsx": SHAPES_COLOURS,
    "src/common/use-thermostat.ts": SHAPES_THERMOSTAT,
  });
  expect(
    commandCalls(join(dir, "src/w"))
      .map(({ field, command }) => `${field}:${command}`)
      .sort(),
  ).toEqual(
    ["heat:setpoint", "locks:locked", "player:seek", "player:volume", "locks:color"].sort(),
  );
});

test("an entity field nested in a list reads its kind", () => {
  const nested = {
    type: "object",
    properties: {
      nodes: {
        type: "array",
        items: { oneOf: [{ properties: { level: { type: "string", domain: "sensor" } } }] },
      },
    },
  };
  expect(deriveCapabilities({ schema: nested, calls: [], reads: [] }).capabilities).toEqual([
    { domain: "sensor", access: "read" },
  ]);
});

test("a kind query reads its kind", () => {
  const dir = writeRun({
    "src/q/index.tsx": `import { defineWidget, useEntities } from "@glasshome/widget-sdk";
function Q() {
  const sensors = useEntities({ kind: "sensor" });
  const lamps = useEntities(() => ({ kind: "light", area: "kitchen" }));
  return <b>{sensors().length + lamps().length}</b>;
}
export default defineWidget({ manifest: { icon: "mdi:x" }, component: Q });
`,
  });
  expect(entityQueries(join(dir, "src/q"))).toEqual(["sensor", "light"]);
  expect(
    deriveCapabilities({ schema: empty, calls: [], reads: [], queried: ["sensor"] }).capabilities,
  ).toEqual([{ domain: "sensor", access: "read" }]);
});
