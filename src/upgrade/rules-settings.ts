import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";

export const C_SETTINGS_RULES = [
  {
    id: "C-config-fold",
    kind: "fix",
    family: "C",
    title: "`configSchema` becomes `settings`",
    before: "configSchema: defineConfig(x), .extend(x)",
    after: "settings: x, { ...base, ...x }",
    why: "settings take field.* values only; the SDK validates stored config itself.",
    example: {
      lang: "tsx",
      before:
        "const configSchema = defineConfig({ on: field.toggle() });\nexport default defineWidget({ manifest, configSchema, component });",
      after:
        "const configSchema = { on: field.toggle() };\nexport default defineWidget({ manifest, settings: configSchema, component });",
    },
    names: [{ module: SDK, names: ["defineConfig"] }],
  },
  {
    id: "C-config-check",
    kind: "fix",
    family: "C",
    title: "Cross-field checks move to `check`",
    before: ".refine, .superRefine or .check on a shape",
    after: "listed",
    why: "Move cross-field checks to defineWidget({ check }). Each issue id names its text in the field's issues, or the form shows the bare id.",
    example: {
      lang: "tsx",
      before:
        "const configSchema = defineConfig({ a: field.number(), b: field.number() }).refine((c) => c.a < c.b);",
      after:
        'const settings = {\n  a: field.number({ title: "A" }),\n  b: field.number({ title: "B", issues: { "b-above-a": "B must be above A." } }),\n};\nexport default defineWidget({ manifest, settings, component,\n  check: (c) => (c.a < c.b ? [] : [{ field: "b", issue: "b-above-a" }]) });',
    },
    names: [{ module: SDK, names: ["defineConfig"] }],
  },
  {
    id: "C-readonly-ids",
    kind: "fix",
    family: "C",
    title: "A field's ids are readonly",
    before: "string[] holding field.entities ids",
    after: "listed",
    why: "A field's ids are readonly. Type the parameter or variable `readonly string[]`.",
    example: {
      lang: "tsx",
      before: "const ids: string[] = props.config.lamps;",
      after: "const ids: readonly string[] = props.config.lamps;",
    },
    names: [{ module: SDK, names: ["field"] }],
  },
  {
    id: "C-config-shape-type",
    kind: "mech",
    family: "C",
    title: "`ConfigShape` becomes `SettingsShape`",
    before: "ConfigShape",
    after: "SettingsShape",
    why: "",
    example: {
      lang: "tsx",
      before: "const shape: ConfigShape = { on: field.toggle() };",
      after: "const shape: SettingsShape = { on: field.toggle() };",
    },
    names: [{ module: SDK, names: ["ConfigShape"] }],
  },
  {
    id: "C-field-type",
    kind: "fix",
    family: "C",
    title: "`Field` is opaque",
    before: "Field<T> used as a zod schema type",
    after: "listed",
    why: "Field is opaque and takes `Field<T, Optional>`. Use `Infer<typeof settings>` for the config type; a field is no zod schema.",
    example: {
      lang: "ts",
      before: "type Lamp = Field<string>;",
      after: "type Config = Infer<typeof settings>;",
    },
    names: [{ module: SDK, names: ["Field"] }],
  },
  {
    id: "C-inline-sdk",
    kind: "mech",
    family: "C",
    title: "`sdkVersion` leaves the manifest",
    before: "manifest: { sdkVersion }",
    after: "key deleted",
    why: "",
    example: {
      lang: "tsx",
      before: 'defineWidget({ manifest: { name: "porch", sdkVersion: "^1.36.0" }, component })',
      after: 'defineWidget({ manifest: { name: "porch" }, component })',
    },
    names: [{ module: SDK, names: ["defineWidget"] }],
  },
  {
    id: "C-manifest-derived",
    kind: "mech",
    family: "C",
    title: "The build derives `schema`, `defaultConfig` and `cssUrl`",
    before: "manifest: { schema, defaultConfig, cssUrl }",
    after: "keys deleted",
    why: "",
    example: {
      lang: "tsx",
      before:
        'defineWidget({ manifest: { name: "porch", schema: { type: "object" }, defaultConfig: { on: true }, cssUrl: "porch.css" }, settings, component })',
      after: 'defineWidget({ manifest: { name: "porch" }, settings, component })',
    },
    names: [{ module: SDK, names: ["defineWidget"] }],
  },
  {
    id: "C-component-return",
    kind: "fix",
    family: "C",
    title: "A component returns `JSX.Element`",
    before: "a component that returns a string, a number or any",
    after: "listed",
    why: "A component returns JSX.Element. Return elements, null or a fragment, and type the return `JSX.Element` or leave it inferred.",
    example: {
      lang: "tsx",
      before: 'component: (props) => (props.config.on ? "on" : 0)',
      after: 'component: (props) => <b>{props.config.on ? "on" : 0}</b>',
    },
    names: [{ module: SDK, names: ["defineWidget"] }],
  },
  {
    id: "C-zod",
    kind: "fix",
    family: "C",
    title: "Saved state without zod",
    before: "useWidgetState(key, z.string(), fallback)",
    after: "useWidgetState(key, fallback), any other schema listed",
    why: "SDK 2 has no zod. Pass an accept guard that returns the value or undefined.",
    example: {
      lang: "tsx",
      before: 'const [pos, setPos] = useWidgetState("pos", z.object({ x: z.number() }), { x: 0 });',
      after:
        'const widget = useWidget();\nconst [pos, setPos] = widget.state("pos", { x: 0 }, (v) => (isPos(v) ? v : undefined));',
    },
    names: [{ module: SDK, names: ["z", "useWidgetState"] }],
  },
] as const satisfies readonly UpgradeRule[];
