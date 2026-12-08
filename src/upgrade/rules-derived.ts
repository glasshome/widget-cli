import type { UpgradeRule } from "./rule-type";

const NONE = [] as const;

export const C_DERIVED_RULES = [
  {
    id: "C-grant-services",
    kind: "fix",
    family: "C",
    title: "Grant services become command words",
    before: "grant services named by Home Assistant service",
    after: "command words",
    why: "join names no command. It narrows ./hass calls only; main-lane commands read playing and shuffle.",
    example: {
      lang: "tsx",
      before:
        'capabilities: [{ domain: "media_player", access: "control", services: ["media_play_pause", "shuffle_set", "join"] }],',
      after:
        'capabilities: [{ domain: "media_player", access: "control", services: ["playing", "shuffle", "join"] }],',
    },
    names: NONE,
  },
  {
    id: "C-derived-grants",
    kind: "mech",
    family: "C",
    title: "The build derives grants",
    before: "capabilities the build derives",
    after: "the key deleted, a grant the build does not derive kept",
    why: "",
    example: {
      lang: "tsx",
      before:
        'manifest: { icon: "mdi:lamp", capabilities: [{ domain: "light", access: "read" }, { domain: "light", access: "control" }] },',
      after: 'manifest: { icon: "mdi:lamp" },',
    },
    names: NONE,
  },
  {
    id: "C-name-folder",
    kind: "check",
    family: "C",
    title: "The name comes from the folder",
    before: "manifest name equal to the folder name",
    after: "name deleted",
    why: 'The name now reads Air Quality, from the folder. Write name: "AirQuality" to keep the old one.',
    example: {
      lang: "tsx",
      before: 'manifest: { name: "AirQuality", icon: "mdi:air-filter" },',
      after: 'manifest: { icon: "mdi:air-filter" },',
    },
    names: NONE,
  },
  {
    id: "C-messages",
    kind: "mech",
    family: "C",
    title: "The build loads your text",
    before: "messages: en beside locales/en.json",
    after: "messages deleted",
    why: "",
    example: {
      lang: "tsx",
      before:
        "export default defineWidget({ manifest, settings, component: Porch, messages: en });",
      after: "export default defineWidget({ manifest, settings, component: Porch });",
    },
    names: NONE,
  },
  {
    id: "C-default-size",
    kind: "mech",
    family: "C",
    title: "Default size comes from the example",
    before: "defaultSize equal to the derived size",
    after: "defaultSize deleted",
    why: "",
    example: {
      lang: "tsx",
      before:
        "manifest: { defaultSize: { w: 2, h: 2 }, examples: [{ size: { w: 2, h: 2 }, config: { entity: [] } }] },",
      after: "manifest: { examples: [{ size: { w: 2, h: 2 }, config: { entity: [] } }] },",
    },
    names: NONE,
  },
  {
    id: "C-derived-example",
    kind: "check",
    family: "C",
    title: "The build writes the plain example",
    before: "examples equal to the derived example",
    after: "examples deleted",
    why: "",
    example: {
      lang: "tsx",
      before:
        'manifest: { icon: "mdi:lamp", examples: [{ size: { w: 2, h: 2 }, config: { entity: [] } }] },',
      after: 'manifest: { icon: "mdi:lamp" },',
    },
    names: NONE,
  },
  {
    id: "C-bare-keys",
    kind: "fix",
    family: "C",
    title: "Text keys lose the widget prefix",
    before: "<widget>.key in locales and t() calls",
    after: "bare key",
    why: "Catalog keys are bare. Drop the porch. prefix from this key.",
    example: {
      lang: "tsx",
      before: "<p>{t(`porch.${mode()}`)}</p>",
      after: "<p>{t(mode())}</p>",
    },
    names: NONE,
  },
  {
    id: "C-example-ids",
    kind: "fix",
    family: "C",
    title: "Examples name demo home ids",
    before: "example ids the demo home lacks",
    after: "listed",
    why: "sensor.ev_soc is not in the demo home. Pick an id from @glasshome/widget-contract/demo-home, or leave the setting out of the example.",
    example: {
      lang: "tsx",
      before: 'examples: [{ size: { w: 2, h: 2 }, config: { level: ["sensor.ev_soc"] } }],',
      after: "examples: [{ size: { w: 2, h: 2 }, config: {} }],",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];

export const P_SCOPE_RULES = [
  {
    id: "P-pkg-scope",
    kind: "fix",
    family: "P",
    title: "Package name carries the scope",
    before: "package name with no scope",
    after: "listed",
    why: "Publishing reads the scope from the package name. Name the package @<scope>/hello, or pass --scope <scope> at publish. Your scope is your Hub username, or an organization slug you admin.",
    example: {
      lang: "json",
      before: '{ "name": "hello" }',
      after: '{ "name": "@acme/hello" }',
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
