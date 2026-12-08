interface UpgradeRule {
  id: string;
  kind: "mech" | "check" | "fix";
  family: "P" | "S2" | "SDK" | "C";
  title: string;
  before: string;
  after: string;
  why: string;
  example: { lang: "tsx" | "ts" | "css" | "json" | "bash"; before: string; after: string };
  names: readonly { module: string; names: readonly string[] | "*" }[];
}

export const UPGRADE_RULES = [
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

export type RuleId = (typeof UPGRADE_RULES)[number]["id"];

export function ruleDoc(id: RuleId): string {
  return `https://glasshome.app/md/widgets/widget-sdk-2-0#${id.toLowerCase()}`;
}
