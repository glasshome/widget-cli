import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WidgetManifest } from "@glasshome/widget-contract";
import { checkManifest, checkWidget, exampleIdItems, exampleStateItems } from "./checks";

let root: string | undefined;
const SDK_HOOK = 'import { useTranslation } from "@glasshome/widget-sdk"; ';

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const manifest: WidgetManifest = {
  name: "Climate",
  minSize: { w: 2, h: 2 },
  maxSize: { w: 4, h: 4 },
  description: "Thermostat",
  sdkVersion: "^1.34.0",
  schema: { type: "object", properties: {} },
  capabilities: [],
};

function widget(files: Record<string, string>, source = ""): string {
  root = mkdtempSync(join(tmpdir(), "checks-"));
  mkdirSync(join(root, "src", "climate", "locales"), { recursive: true });
  writeFileSync(join(root, "src", "climate", "index.tsx"), source);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(root, "src", "climate", "locales", name), text);
  }
  return root;
}

const summary = (cwd: string, m: WidgetManifest = manifest) =>
  checkWidget(cwd, "climate", m).map((item) => `${item.status} ${item.rule} ${item.file}`);

const messages = (cwd: string, m: WidgetManifest = manifest) =>
  checkWidget(cwd, "climate", m)
    .map((item) => item.message)
    .join("\n");

describe("checkWidget", () => {
  test("a clean widget passes", () => {
    const cwd = widget(
      { "en.json": '{"hi":"Hello"}' },
      SDK_HOOK + 'const { t } = useTranslation();\nt("hi")',
    );
    expect(checkWidget(cwd, "climate", manifest)).toEqual([]);
  });

  test("a manifest key written in en.json is author-defined", () => {
    const cwd = widget({ "en.json": '{"manifest.name":"X"}' });
    expect(messages(cwd)).toContain("author_defined");
  });

  test("a locale's reserved name over the limit, text past the grammar or an unknown key fails", () => {
    const long = "n".repeat(101);
    const cwd = widget({
      "en.json": '{"hi":"Hello"}',
      "fr.json": JSON.stringify({ hi: "Salut", "manifest.name": long }),
      "es.json": JSON.stringify({ hi: "Hola", "manifest.name": "Clima {x}" }),
      "de.json": JSON.stringify({ hi: "Hallo", "manifest.config.nope.title": "x" }),
    });
    const items = checkWidget(cwd, "climate", manifest);
    expect(items.every((item) => item.status === "error" && item.rule === "CHECK-catalog")).toBe(
      true,
    );
    expect(items.map((item) => item.file)).toContain("src/climate/locales/fr.json");
    const text = items.map((item) => item.message).join("\n");
    expect(text).toContain("too_long");
    expect(text).toContain("grammar");
    expect(text).toContain("unknown_key");
  });

  test("a literal t() key missing from en.json fails with key, file and line", () => {
    const cwd = widget(
      { "en.json": '{"hi":"Hello"}' },
      SDK_HOOK + 'const { t } = useTranslation();\nt("missing");',
    );
    expect(checkWidget(cwd, "climate", manifest)).toEqual([
      {
        status: "error",
        file: "src/climate/index.tsx",
        line: 2,
        rule: "CHECK-t-key",
        message: "missing is not in src/climate/locales/en.json",
        doc: "https://glasshome.app/md/widgets/widget-cli#check-t-key",
      },
    ]);
  });

  test("non-literal t() keys are not checked", () => {
    const source =
      SDK_HOOK + 'const { t } = useTranslation();\nt(someVar);\nt(`a.${x}`);\nt("a" + b);';
    const cwd = widget({ "en.json": '{"hi":"Hello"}' }, source);
    expect(checkWidget(cwd, "climate", manifest)).toEqual([]);
  });

  test("a renamed destructure and the SDK import are checked", () => {
    const source =
      'import { t, useTranslation } from "@glasshome/widget-sdk";\nconst { t: tr } = useTranslation();\ntr("one");\nt("two");';
    const cwd = widget({ "en.json": "{}" }, source);
    expect(
      checkWidget(cwd, "climate", manifest).map((item) => `${item.line} ${item.message}`),
    ).toEqual([
      "3 one is not in src/climate/locales/en.json",
      "4 two is not in src/climate/locales/en.json",
    ]);
  });

  test("an en.json that does not parse is an error", () => {
    const cwd = widget({ "en.json": "{oops" });
    expect(summary(cwd)).toEqual(["error CHECK-catalog src/climate/locales/en.json"]);
    expect(messages(cwd)).toContain("does not parse");
  });

  test("a locale key absent from en.json warns; an unparseable locale file errors", () => {
    const cwd = widget({
      "en.json": '{"hi":"Hello"}',
      "fr.json": '{"hi":"Bonjour","extra":"Plus"}',
      "de.json": "[]",
    });
    expect(summary(cwd)).toEqual([
      "error CHECK-catalog src/climate/locales/de.json",
      "warn CHECK-catalog-key src/climate/locales/fr.json",
    ]);
  });

  test("a refused locale file name errors", () => {
    const cwd = widget({ "en.json": "{}", "en-XA.json": "{}", "pt.json": "{}" });
    expect(summary(cwd)).toEqual([
      "error CHECK-catalog src/climate/locales/en-XA.json",
      "error CHECK-catalog src/climate/locales/pt.json",
    ]);
  });

  test("pipeline bookkeeping beside a locale is not a locale", () => {
    const cwd = widget({
      "en.json": "{}",
      "fr.json": '{"hi":"Bonjour"}',
      "fr.hash.json": "{}",
      "fr.pins.json": "{}",
    });
    expect(summary(cwd).filter((line) => line.startsWith("error"))).toEqual([]);
  });

  test("an unshipped language still fails", () => {
    const cwd = widget({ "en.json": "{}", "pt.json": "{}", "pt.hash.json": "{}" });
    expect(messages(cwd)).toContain('"pt" is not a language GlassHome ships');
  });

  test("a blank name fails", () => {
    const cwd = widget({});
    const blank = { ...manifest, name: "ㅤ" };
    expect(summary(cwd, blank)).toContain("error CHECK-name dist/climate/manifest.json");
    expect(messages(cwd, blank)).toContain("blank");
  });

  test("a reserved value the catalog grammar cannot carry warns and stays English", () => {
    const cwd = widget({});
    expect(checkWidget(cwd, "climate", { ...manifest, description: "Use {x}" })).toEqual([
      expect.objectContaining({
        status: "warn",
        rule: "CHECK-reserved-english",
        message: "manifest.description stays English",
      }),
    ]);
  });
});

describe("checkManifest", () => {
  const built = (text: string | null) => {
    root = mkdtempSync(join(tmpdir(), "checks-"));
    mkdirSync(join(root, "dist", "climate"), { recursive: true });
    if (text !== null) writeFileSync(join(root, "dist", "climate", "manifest.json"), text);
    return root;
  };

  test("a built manifest the schema accepts is read", () => {
    const read = checkManifest(built(JSON.stringify(manifest)), "climate");
    expect(read.ok && read.manifest.name).toBe("Climate");
  });

  test("a missing, unreadable or invalid built manifest is a CHECK-manifest error", () => {
    for (const text of [null, "{oops", JSON.stringify({ name: "Climate" })]) {
      const read = checkManifest(built(text), "climate");
      expect(read.ok ? null : `${read.item.rule} ${read.item.file}`).toBe(
        "CHECK-manifest dist/climate/manifest.json",
      );
      rmSync(root ?? "", { recursive: true, force: true });
    }
  });
});

describe("exampleIdItems", () => {
  const schema = {
    type: "object",
    properties: { lamp: { type: "array", domain: "light", items: { type: "string" } } },
  };
  const example = (config: Record<string, unknown>) => [
    { label: "P", size: { w: 2, h: 2 }, config },
  ];

  test("an id outside the demo home is an error naming one from it", () => {
    expect(exampleIdItems("porch", example({ lamp: ["light.porch_left"] }), schema)).toEqual([
      {
        status: "error",
        file: "src/porch/index.tsx",
        rule: "CHECK-example-id",
        message: "Example P names light.porch_left, which the demo home does not have.",
        fix: "Use an id from the demo home, such as light.bathroom.",
        doc: "https://glasshome.app/md/widgets/widget-cli#check-example-id",
      },
    ]);
  });

  test("an id in the demo home passes", () => {
    expect(exampleIdItems("porch", example({ lamp: ["light.bathroom"] }), schema)).toEqual([]);
  });

  test("a single-id field and an id inside a variant list are read", () => {
    const nested = {
      type: "object",
      properties: {
        sun: { type: "string", domain: "sun" },
        nodes: {
          type: "array",
          items: {
            oneOf: [
              {
                type: "object",
                properties: {
                  level: { type: "array", domain: "sensor", items: { type: "string" } },
                },
              },
            ],
          },
        },
      },
    };
    const items = exampleIdItems(
      "flow",
      example({ sun: "sun.nowhere", nodes: [{ level: ["sensor.ev_soc"] }, { level: [] }] }),
      nested,
    );
    expect(items.map((item) => item.message)).toEqual([
      "Example P names sun.nowhere, which the demo home does not have.",
      "Example P names sensor.ev_soc, which the demo home does not have.",
    ]);
  });

  test("text outside an entity field is not an id", () => {
    const labelled = {
      type: "object",
      properties: { title: { type: "string" }, lamp: schema.properties.lamp },
    };
    expect(exampleIdItems("porch", example({ title: "light.porch_left" }), labelled)).toEqual([]);
    expect(exampleIdItems("porch", example({ lamp: ["light.porch_left"] }), undefined)).toEqual([]);
  });

  test("checkWidget reports the built manifest's example ids", () => {
    const cwd = widget({});
    const withExample: WidgetManifest = {
      ...manifest,
      schema,
      examples: example({ lamp: ["light.porch_left"] }),
    };
    expect(summary(cwd, withExample)).toEqual(["error CHECK-example-id src/climate/index.tsx"]);
  });
});

describe("exampleStateItems", () => {
  const example = (state: Record<string, string>) => [
    { label: "Garage", size: { w: 3, h: 3 }, config: {}, state },
  ];
  const doc = "https://glasshome.app/md/widgets/widget-cli#check-example-state";

  test("a device the demo home lacks is an error", () => {
    expect(exampleStateItems("area", example({ "cover.barn_door": "open" }))).toEqual([
      {
        status: "error",
        file: "src/area/index.tsx",
        rule: "CHECK-example-state",
        message: "Example Garage sets cover.barn_door, which the demo home does not have.",
        fix: "Use an id from the demo home.",
        doc,
      },
    ]);
  });

  test("an entity that takes no state is an error", () => {
    const [item] = exampleStateItems("area", example({ "binary_sensor.garage_motion": "on" }));
    expect(item?.message).toBe(
      "Example Garage sets binary_sensor.garage_motion, which takes no state.",
    );
    expect(item?.fix).toBe(
      "Set a light, switch, fan, cover, lock, climate, water heater or media player.",
    );
  });

  test("a word the entity does not take names the words it does", () => {
    const [item] = exampleStateItems("area", example({ "cover.garage_door": "ajar" }));
    expect(item?.message).toBe('Example Garage sets cover.garage_door to "ajar".');
    expect(item?.fix).toBe("Use one of: open, closed.");
  });

  test("a valid state passes", () => {
    expect(
      exampleStateItems(
        "area",
        example({ "cover.garage_door": "open", "light.garage_ceiling": "on" }),
      ),
    ).toEqual([]);
  });

  test("checkWidget reports a bad state", () => {
    const manifest = {
      name: "area",
      minSize: { w: 1, h: 1 },
      maxSize: { w: 4, h: 4 },
      sdkVersion: "^2.0.0",
      examples: example({ "cover.garage_door": "ajar" }),
    } as WidgetManifest;
    const rules = checkWidget(mkdtempSync(join(tmpdir(), "state-")), "area", manifest).map(
      (item) => item.rule,
    );
    expect(rules).toContain("CHECK-example-state");
  });
});
