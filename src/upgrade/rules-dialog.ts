import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_DIALOG_RULES = [
  {
    id: "C-dialog-bag",
    kind: "check",
    family: "C",
    title: "Dialog parts object goes",
    before: "dialogParts object spread into WidgetDialog",
    after: "the object, the spread and its imports deleted",
    why: "Delete ./parts if nothing else uses it.",
    example: {
      lang: "tsx",
      before:
        'import { dialogParts } from "./parts";\n<WidgetDialog {...dialogProps} {...dialogParts} sheet={() => <Rows />} />',
      after: "<Widget sheet={() => <Rows />}><Widget.Head /></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-dialog-size",
    kind: "check",
    family: "C",
    title: "Dialog width becomes sheet size",
    before: 'maxWidth="4xl" or size="lg" on WidgetDialog',
    after: 'the prop deleted, sheetSize="full" for a wide one',
    why: "The sheet takes sheetSize: sm, md or full. A width that is not a plain string is dropped; pick a size.",
    example: {
      lang: "tsx",
      before: '<WidgetDialog {...dialogProps} maxWidth="4xl" />',
      after: '<WidgetDialog {...dialogProps} sheetSize="full" />',
    },
    names: NONE,
  },
  {
    id: "C-dialog-settings",
    kind: "check",
    family: "C",
    title: "Settings save themselves",
    before: "configSchema, config and onConfigSave on WidgetDialog",
    after: "the props deleted",
    why: "SDK 2 saves settings itself; move what save did into defineWidget({ migrate }) or a check.",
    example: {
      lang: "tsx",
      before:
        "<WidgetDialog {...dialogProps} configSchema={configSchema} config={props.config} onConfigSave={save} />",
      after:
        'const settings = { entities: field.entities("light", { issues: { none: "Pick at least one light." } }) };\nconst check = (config: { entities: readonly string[] }) =>\n  config.entities.length > 0 ? [] : [{ field: "entities" as const, issue: "none" }];\nexport default defineWidget({ manifest, settings, check, component: Porch });',
    },
    names: NONE,
  },
  {
    id: "C-dialog-content",
    kind: "fix",
    family: "C",
    title: "Dialog content becomes the sheet",
    before: "controlsContent, editContent and the other dialog tabs",
    after: "sheet={() => ...}, the edit tabs listed",
    why: "The settings view draws itself from defineWidget({ settings }). Carry what your own form showed onto the fields: labels for option words, when for a setting that only some values use.",
    example: {
      lang: "tsx",
      before:
        "<Widget><Widget.Head /></Widget>\n<WidgetDialog {...dialogProps} controlsContent={<Rows />} editContent={<Form />} />",
      after: "<Widget sheet={() => <Rows />}><Widget.Head /></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-dialog-open",
    kind: "fix",
    family: "C",
    title: "Open the sheet through `useWidget`",
    before: "openDialog(), closeDialog(), setShowDialog()",
    after: "widget.openSheet(), widget.closeSheet()",
    why: "openSheet opens only while a press inside the widget is handled, and only on a widget that has a sheet; the SDK empty state opens settings on a tap or a hold.",
    example: {
      lang: "tsx",
      before: '<button onClick={() => setShowDialog(true)}>{t("porch.more")}</button>',
      after:
        'const widget = useWidget();\n<button onClick={() => widget.openSheet()}>{t("porch.more")}</button>',
    },
    names: [{ module: SDK, names: ["useWidgetDialog"] }],
  },
  {
    id: "C-debug-data",
    kind: "fix",
    family: "C",
    title: "Debug data is JSON",
    before: "debugData holding a Map or an undefined value",
    after: "listed",
    why: "debugData is JSON in SDK 2: a Map or undefined value drops.",
    example: {
      lang: "tsx",
      before: "<WidgetDialog {...dialogProps} debugData={{ seen: new Map(), at: undefined }} />",
      after:
        "<Widget debug={{ seen: Object.fromEntries(seen()), at: null }}><Widget.Head /></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-schema-form",
    kind: "fix",
    family: "C",
    title: "Settings form draws itself",
    before: "<SchemaForm schema={configSchema} />",
    after: "listed",
    why: "The sheet draws the settings form from defineWidget({ settings }).",
    example: {
      lang: "tsx",
      before: "<SchemaForm schema={configSchema} value={c} onChange={save} />",
      after:
        'const settings = { entities: field.entities("light") };\nexport default defineWidget({ manifest, settings, component: Porch });',
    },
    names: [{ module: SDK, names: ["SchemaForm"] }],
  },
  {
    id: "C-own-dialog",
    kind: "fix",
    family: "C",
    title: "Your own dialog becomes a sheet page",
    before: "<ResponsiveDialog> in the widget",
    after: "listed with the widget.openSheet page it becomes",
    why: 'Open a page from the tap: widget.openSheet({ title: t("todo.edit"), line: t("todo.line"), size: "md", actions: [{ label: t("todo.save"), run: save }], view: () => <Form /> }).',
    example: {
      lang: "tsx",
      before:
        '<ResponsiveDialog open={open()} onOpenChange={setOpen}>\n  <ResponsiveDialogContent ariaLabel={t("todo.edit")}><Form /></ResponsiveDialogContent>\n</ResponsiveDialog>',
      after:
        'const widget = useWidget();\nconst edit = () =>\n  widget.openSheet({ title: t("todo.edit"), actions: [{ label: t("todo.save"), run: save }], view: () => <Form /> });',
    },
    names: [
      {
        module: SDK,
        names: [
          "ResponsiveDialog",
          "ResponsiveDialogBody",
          "ResponsiveDialogContent",
          "ResponsiveDialogDescription",
          "ResponsiveDialogFooter",
          "ResponsiveDialogHeader",
          "ResponsiveDialogTitle",
        ],
      },
    ],
  },
] as const satisfies readonly UpgradeRule[];
