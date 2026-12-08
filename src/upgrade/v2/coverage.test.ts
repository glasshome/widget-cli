import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, test } from "bun:test";
import { exportNames } from "@glasshome/widget-contract/sdk-floor";
import { WIDGET_SURFACE_V2 } from "@glasshome/widget-contract/widget-surface";
import { UPGRADE_RULES } from "../rules";
import { CHANGED_SEMANTICS } from "./changed-semantics";
import census from "./census-names.json";
import names from "./sdk2-names.json";

const history = JSON.parse(
  readFileSync(require.resolve("@glasshome/widget-sdk/export-history"), "utf8"),
) as Record<string, string[]>;

const named = (module: string, name: string): boolean =>
  UPGRADE_RULES.some((rule) =>
    rule.names.some(
      (entry) =>
        entry.module === module &&
        (entry.names === "*" || (entry.names as readonly string[]).includes(name)),
    ),
  );

function subpathNames(subpath: string): ReadonlySet<string> {
  const entry = resolve(
    dirname(require.resolve("@glasshome/widget-sdk/package.json")),
    "dist",
    subpath,
    "index.js",
  );
  const read = (path: string): string | null => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  return new Set(exportNames(read(entry) ?? "", (spec) => read(resolve(dirname(entry), spec))));
}

const SDK2_RUNTIME = new Set(names.runtime);
const SDK2_TYPES = new Set(names.types);
const HASS_NAMES = new Set(["hassField", "useHass"]);
const HOST_NAMES = subpathNames("host");
const served = (module: string, name: string): boolean => {
  if (module === "@glasshome/widget-sdk" || module === "@glasshome/ui/solid")
    return SDK2_RUNTIME.has(name) || SDK2_TYPES.has(name) || HASS_NAMES.has(name);
  return (WIDGET_SURFACE_V2.modules[module] ?? []).includes(name);
};

test("the host entry's names are not SDK 2 author names", () => {
  expect([...HOST_NAMES].filter((name) => SDK2_RUNTIME.has(name))).toEqual([]);
});

const AWAITING_RULE: Readonly<Record<string, string>> = {
  WidgetDialog: "07m.23 C-widget-wrap",
  buildDebugData: "07m.26 C-debug-extras",
  useWidgetEntityGroup: "07m.26 C-empty-state",
  useConfirm: "07m.27 C-confirm",
  useToggle: "07m.27 C-service-shortcuts",
  useTurnOff: "07m.27 C-service-shortcuts",
  useTurnOn: "07m.27 C-service-shortcuts",
  countActiveEntities: "07m.28 C-entity-field-on",
  isEntityActive: "07m.28 C-entity-field-on",
  getEntityAttribute: "07m.28 C-attribute-read",
  hassMediaUrl: "07m.28 C-hass-raw",
  PanelEntityRow: "07m.30 C-section-rows",
  PanelFacts: "07m.30 C-sheet-parts",
  PanelRow: "07m.30 C-sheet-parts",
  PanelRows: "07m.30 C-section-rows",
  PanelSection: "07m.30 C-sheet-parts",
  Select: "07m.30 C-choice",
  SelectContent: "07m.30 C-choice",
  SelectItem: "07m.30 C-choice",
  SelectTrigger: "07m.30 C-choice",
  SelectValue: "07m.30 C-choice",
  SwatchPicker: "07m.30 C-choice",
  Tabs: "07m.30 C-choice",
  TabsContent: "07m.30 C-choice",
  TabsList: "07m.30 C-choice",
  TabsTrigger: "07m.30 C-choice",
  Toggle: "07m.30 C-action",
  ToggleGroup: "07m.30 C-choice",
  ToggleGroupItem: "07m.30 C-choice",
  Button: "07m.30 C-action",
  ButtonGroup: "07m.30 C-action",
  WidgetContent: "no rule scheduled",
  WidgetGlyph: "no rule scheduled",
};

const droppedNames = (history["1.36.1"] ?? []).filter(
  (name) => !served("@glasshome/widget-sdk", name) && !HOST_NAMES.has(name),
);
const uncovered = droppedNames.filter((name) => !named("@glasshome/widget-sdk", name));

test("every SDK 1.36.1 name SDK 2 drops has a rule or a recorded wait for the task that adds it", () => {
  expect(
    Object.fromEntries(uncovered.map((name) => [name, AWAITING_RULE[name] ?? "no rule"])),
  ).toEqual(
    Object.fromEntries(Object.entries(AWAITING_RULE).filter(([name]) => uncovered.includes(name))),
  );
  expect(Object.keys(AWAITING_RULE).filter((name) => !uncovered.includes(name))).toEqual([]);
});

test("every census name SDK 2 does not serve has a rule or a recorded wait", () => {
  const missing = Object.entries(census as Record<string, string[]>).flatMap(([module, names]) =>
    names
      .filter((name) => !served(module, name) && !named(module, name))
      .map((name) => `${module} ${name}`),
  );
  expect(missing.filter((entry) => AWAITING_RULE[entry.split(" ")[1] ?? ""] === undefined)).toEqual(
    [],
  );
});

test("every served name whose meaning changed has a rule", () => {
  expect(CHANGED_SEMANTICS.filter(({ module, name }) => !named(module, name))).toEqual([]);
  expect(
    CHANGED_SEMANTICS.filter(({ module, name }) => !served(module, name)).map((c) => c.name),
  ).toEqual([]);
});
