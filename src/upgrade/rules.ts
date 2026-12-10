import type { UpgradeRule } from "./rule-type";
import { C_CONTEXT_RULES, C_WIDGET_RULES } from "./rules-context";
import { C_CALL_RULES, C_DATA_RULES } from "./rules-data";
import { C_CONTROL_RULES } from "./rules-controls";
import { C_CSS_RULES } from "./rules-css";
import { C_DEFINE_RULES } from "./rules-define";
import { C_DERIVED_RULES, P_SCOPE_RULES } from "./rules-derived";
import { C_DIALOG_RULES } from "./rules-dialog";
import { C_GROUP_RULES } from "./rules-group";
import { C_HASS_RULES } from "./rules-hass";
import { C_HEAD_RULES, C_TILE_RULES } from "./rules-head";
import { C_COMMAND_RULES } from "./rules-command";
import { C_GESTURE_RULES } from "./rules-gestures";
import { C_SHEET_RULES } from "./rules-sheet";
import { C_SETTINGS_RULES } from "./rules-settings";
import { C_SHEET_PARTS_RULES } from "./rules-sheet-parts";
import { C_SHELL_RULES } from "./rules-shell";
import { SDK_IMPORT_RULES } from "./rules-sdk";
import { SOLID_DOM_RULES } from "./rules-solid-dom";
import { SOLID_MODULE_RULES } from "./rules-solid-modules";

const SDK_RULES = [
  {
    id: "SDK-config",
    kind: "fix",
    family: "SDK",
    title: "Raw zod schemas become `defineConfig`",
    before: "raw zod, widgetFields.*",
    after: "defineConfig with field.*",
    why: "A field the upgrade cannot map stays raw zod inside defineConfig. Write its field.* call.",
    example: {
      lang: "ts",
      before:
        'export const configSchema = z.object({ on: z.boolean().default(false).meta({ title: "On" }) });',
      after:
        'export const configSchema = defineConfig({ on: field.toggle({ title: "On", default: false }) });',
    },
    names: [{ module: "@glasshome/widget-sdk", names: ["widgetFields", "z"] }],
  },
] as const satisfies readonly UpgradeRule[];

const NONE = [] as const;

const P_RULES = [
  {
    id: "P-tsconfig",
    kind: "mech",
    family: "P",
    title: "`tsconfig.json` extends the SDK",
    before: "template tsconfig, jsxImportSource solid-js",
    after: "extends the SDK base, jsxImportSource @solidjs/web",
    why: "",
    example: {
      lang: "json",
      before:
        '{ "compilerOptions": { "jsx": "preserve", "jsxImportSource": "solid-js" }, "include": ["src"] }',
      after: '{ "extends": "@glasshome/widget-sdk/tsconfig", "include": ["src"] }',
    },
    names: NONE,
  },
  {
    id: "P-vite",
    kind: "check",
    family: "P",
    title: "`vite.config.ts` is yours alone",
    before: "template vite.config.ts, or one with glasshomeWidgets",
    after: "deleted, or glasshomeWidgets dropped and the Solid 2 plugin",
    why: "bun widget build never reads vite.config.ts; keep it only for your own tooling.",
    example: {
      lang: "ts",
      before:
        'import solid from "vite-plugin-solid";\nexport default defineConfig({ plugins: [solid(), glasshomeWidgets()], server: { port: 4000 } });',
      after:
        'import solid from "@solidjs/vite-plugin";\nexport default defineConfig({ plugins: [solid({ dev: false, refresh: false })], server: { port: 4000 } });',
    },
    names: [{ module: "vite-plugin-solid", names: "*" }],
  },
  {
    id: "P-vitest",
    kind: "mech",
    family: "P",
    title: "Vitest uses the Solid 2 plugin",
    before: "vite-plugin-solid in vitest.config.ts",
    after: "@solidjs/vite-plugin, dedupe lists the Solid 2 packages",
    why: "",
    example: {
      lang: "ts",
      before: 'import solid from "vite-plugin-solid";',
      after: 'import solid from "@solidjs/vite-plugin";',
    },
    names: [{ module: "vite-plugin-solid", names: "*" }],
  },
  {
    id: "P-pkg",
    kind: "mech",
    family: "P",
    title: "Build tools leave `package.json`",
    before: "template package.json, or vite and its plugins",
    after: "the SDK 2 scaffold package.json, or the unused build tools removed",
    why: "",
    example: {
      lang: "json",
      before:
        '"devDependencies": { "vite": "^6.0.0", "vite-plugin-solid": "^2.11.0", "@types/bun": "latest" }',
      after: '"devDependencies": {}',
    },
    names: NONE,
  },
  {
    id: "P-deps",
    kind: "mech",
    family: "P",
    title: "Dependencies move to SDK 2",
    before: "SDK 1, Solid 1, CLI 0.x and TypeScript 5 pins",
    after: "the SDK 2 pins in devDependencies",
    why: "",
    example: {
      lang: "json",
      before: '"peerDependencies": { "@glasshome/widget-sdk": "^1.36.1", "solid-js": "^1.9.11" }',
      after:
        '"devDependencies": { "@glasshome/widget-sdk": "^2.0.0", "@solidjs/web": "^2.0.3", "solid-js": "^2.0.3" }',
    },
    names: NONE,
  },
  {
    id: "P-deps-solid1",
    kind: "fix",
    family: "P",
    title: "Packages that need Solid 1",
    before: "a dependency whose peer is solid-js 1",
    after: "listed",
    why: "@solid-primitives/media needs Solid 1. Remove it or move to its Solid 2 release.",
    example: {
      lang: "json",
      before: '"dependencies": { "@solid-primitives/media": "^2.2.9" }',
      after: '"dependencies": {}',
    },
    names: NONE,
  },
  {
    id: "P-testing",
    kind: "check",
    family: "P",
    title: "Tests flush before reading",
    before: "a write, then a read, in a test",
    after: "flush() between them, testing-library 1",
    why: "Solid 2 applies writes on flush. Call flush() before reading.",
    example: {
      lang: "tsx",
      before: 'setOn(true);\nexpect(el.dataset.on).toBe("true");',
      after: 'setOn(true);\nflush();\nexpect(el.dataset.on).toBe("true");',
    },
    names: NONE,
  },
  {
    id: "P-scripts",
    kind: "fix",
    family: "P",
    title: "Scripts call the widget CLI",
    before: "template scripts, retired commands and flags",
    after: "one widget script, current commands, retired flags listed",
    why: "The CLI builds, runs and checks the widget itself. Reach it through one widget script, as in bun widget build.",
    example: {
      lang: "json",
      before:
        '"scripts": { "build": "tsc --noEmit && vite build", "dev": "vite build --watch", "typecheck": "tsc --noEmit" }',
      after: '"scripts": { "widget": "glasshome-widget" }',
    },
    names: NONE,
  },
  {
    id: "P-manifest",
    kind: "fix",
    family: "P",
    title: "Manifest moves into `defineWidget`",
    before: "src/<w>/manifest.json",
    after: "defineWidget({ manifest }), the file deleted",
    why: "configVersion 3 now comes from the migrate keys: write keyed steps up to 3 (C-migrate-steps).",
    example: {
      lang: "tsx",
      before:
        '// manifest.json: { "name": "porch", "version": "1.2.0", "configVersion": 3, "icon": "mdi:door", "description": "Porch light" }\nexport default defineWidget({ component: Porch });',
      after:
        'export default defineWidget({\n  manifest: { name: "porch", icon: "mdi:door", description: "Porch light" },\n  migrate: { 2: (config) => config, 3: (config) => config }, component: Porch,\n});',
    },
    names: NONE,
  },
  {
    id: "P-agents",
    kind: "mech",
    family: "P",
    title: "Agent guides get CLI 1 text",
    before: "AGENTS.md and the skill hold the CLI 0.x guide",
    after: "both hold the CLI 1 guide",
    why: "",
    example: {
      lang: "bash",
      before: "AGENTS.md  # holds the CLI 0.x guide",
      after: "AGENTS.md .claude/skills/glasshome-widget/SKILL.md  # both hold the CLI 1 guide",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];

export const UPGRADE_RULES = [
  ...P_RULES,
  ...P_SCOPE_RULES,
  ...SOLID_MODULE_RULES,
  ...SOLID_DOM_RULES,
  ...SDK_RULES,
  ...C_SETTINGS_RULES,
  ...SDK_IMPORT_RULES,
  ...C_DEFINE_RULES,
  ...C_CONTEXT_RULES,
  ...C_DATA_RULES,
  ...C_COMMAND_RULES,
  ...C_CALL_RULES,
  ...C_HASS_RULES,
  ...C_WIDGET_RULES,
  ...C_DIALOG_RULES,
  ...C_TILE_RULES,
  ...C_SHEET_RULES,
  ...C_SHELL_RULES,
  ...C_CONTROL_RULES,
  ...C_GESTURE_RULES,
  ...C_GROUP_RULES,
  ...C_HEAD_RULES,
  ...C_SHEET_PARTS_RULES,
  ...C_CSS_RULES,
  ...C_DERIVED_RULES,
] as const;

export type RuleId = (typeof UPGRADE_RULES)[number]["id"];

export function ruleDoc(id: RuleId): string {
  return `https://glasshome.app/md/widgets/widget-sdk-2-0#${id.toLowerCase()}`;
}
