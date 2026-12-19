import type { UpgradeRule } from "./rule-type";

const NONE = [] as const;

export const C_DEFINE_RULES = [
  {
    id: "C-watch-shapes",
    kind: "fix",
    family: "C",
    title: "History, forecast and error shapes",
    before: "forecast, history and watch error shapes SDK 2 changed",
    after: "listed",
    why: "A watch error carries a kind, refused or failed, and no message. Read error.kind and word each kind yourself.",
    example: {
      lang: "tsx",
      before: "<p>{history()?.error?.message}</p>",
      after:
        '<Show when={history()?.error}>\n  {(error) => <p>{error().kind === "refused" ? t("porch.refused") : t("porch.failed")}</p>}\n</Show>',
    },
    names: NONE,
  },
  {
    id: "C-widget-props",
    kind: "mech",
    family: "C",
    title: "Props type comes from `settings`",
    before: "type Config = Infer<typeof settings>, props: { config: Config }",
    after: "props: WidgetProps<typeof settings>",
    why: "",
    example: {
      lang: "tsx",
      before:
        "type PorchConfig = Infer<typeof settings>; function Porch(props: { config: PorchConfig }) { return <Widget />; }",
      after: "function Porch(props: WidgetProps<typeof settings>) { return <Widget />; }",
    },
    names: NONE,
  },
  {
    id: "C-migrate-steps",
    kind: "fix",
    family: "C",
    title: "`migrate` takes keyed steps",
    before: "configVersion and a migrate function",
    after: "keyed migrate steps, the function listed",
    why: 'migrate takes keyed steps: migrate: { 2: (config) => ({ ...config, units: "c" }) }. The highest key is the config version.',
    example: {
      lang: "tsx",
      before:
        'manifest: { name: "porch", configVersion: 2 },\nmigrate: (config, from) => (from < 2 ? { ...config, units: "c" } : config),',
      after:
        'manifest: { name: "porch" },\nmigrate: { 2: (config) => ({ ...config, units: "c" }) },',
    },
    names: NONE,
  },
  {
    id: "C-definition-reads",
    kind: "fix",
    family: "C",
    title: "A widget definition is sealed",
    before: "def.validate, def.defaultConfig, def.schema, def.configVersion and every other field",
    after: "readDefinition(def).validate, listed",
    why: "Authors do not read definitions. A test that needs one imports readDefinition from @glasshome/widget-sdk/testing; widget code deletes the read.",
    example: {
      lang: "ts",
      before:
        'import porch from "../src/porch";\nexpect(porch.validate(porch.defaultConfig).ok).toBe(true);',
      after:
        'import { readDefinition } from "@glasshome/widget-sdk/testing";\nimport porch from "../src/porch";\nexpect(readDefinition(porch).validate(readDefinition(porch).defaultConfig).ok).toBe(true);',
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
