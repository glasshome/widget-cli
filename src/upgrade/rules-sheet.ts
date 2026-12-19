import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_SHEET_RULES = [
  {
    id: "C-widget-wrap",
    kind: "fix",
    family: "C",
    title: "Every widget renders `<Widget>`",
    before: "a widget root with no <Widget>, a dialog beside it",
    after: "<Widget sheet><Widget.Layer>root</Widget.Layer></Widget>",
    why: "Your widget now wears the frosted shell with rounded corners. Draw your own surface inside Widget.Layer, which the shell clips; a corners setting no longer applies.",
    example: {
      lang: "tsx",
      before:
        'const { dialogProps, openDialog } = useWidgetDialog();\nconst g = useWidgetGestures(() => ({ tap: toggle, hold: { action: openDialog } }));\nreturn (<><div class="aura-root" ref={g.bindElement} onPointerDown={g.onPointerDown}><Glow /></div>\n  <WidgetDialog {...dialogProps} sheet={() => <Rows />} /></>);',
      after:
        'const g = useWidgetGestures(() => ({ tap: toggle }));\nreturn (<Widget sheet={() => <Rows />}>\n  <Widget.Layer><div class="aura-root" ref={g}><Glow /></div></Widget.Layer>\n</Widget>);',
    },
    names: [{ module: SDK, names: ["WidgetDialog"] }],
  },
  {
    id: "C-widget-sheet",
    kind: "fix",
    family: "C",
    title: "The sheet moves onto `<Widget>`",
    before: "<WidgetDialog> beside <Widget>",
    after: "sheet, sheetSize, empty and debug on <Widget>",
    why: "A sheet on <Widget> has no custom tabs. Move each tab's content into a Sheet.Section. The sheet lists the first entity field's entities itself when it holds two or more, and holding one narrows sheet={(scope) => ...} to it: drop your own member rows and read scope.",
    example: {
      lang: "tsx",
      before:
        'const { dialogProps } = useWidgetDialog();\nreturn (<><Widget><Widget.Head /></Widget>\n  <WidgetDialog {...dialogProps} sheet={() => <Rows />} sheetSize="full" /></>);',
      after: 'return (<Widget sheet={() => <Rows />} sheetSize="full"><Widget.Head /></Widget>);',
    },
    names: [{ module: SDK, names: ["WidgetDialog", "useWidgetDialog"] }],
  },
  {
    id: "C-sheet-absent",
    kind: "mech",
    family: "C",
    title: "A missing sheet is `undefined`",
    before: "{...(cond ? { sheet } : {})}",
    after: "sheet={cond ? sheet : undefined}",
    why: "",
    example: {
      lang: "tsx",
      before: "<Widget {...(hasRows() ? { sheet: () => <Rows /> } : {})}>",
      after: "<Widget sheet={hasRows() ? () => <Rows /> : undefined}>",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
