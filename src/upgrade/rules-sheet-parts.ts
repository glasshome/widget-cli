import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_SHEET_PARTS_RULES = [
  {
    id: "C-sheet-parts",
    kind: "fix",
    family: "C",
    title: "Panel parts become `Sheet` parts",
    before: "PanelSection, PanelRow, PanelFacts",
    after: "Sheet.Section, Sheet.Row, Sheet.Facts",
    why: "",
    example: {
      lang: "tsx",
      before:
        '<PanelSection label={t("porch.lights")}><PanelRow icon="mdi:lamp" name={n()} onTap={go} on={lit()} /></PanelSection>',
      after:
        '<Sheet.Section label={t("porch.lights")}><Sheet.Row icon="mdi:lamp" name={n()} tap={go} active={lit()} /></Sheet.Section>',
    },
    names: [{ module: SDK, names: ["PanelFact", "PanelFacts", "PanelRow", "PanelSection"] }],
  },
  {
    id: "C-section-rows",
    kind: "fix",
    family: "C",
    title: "Entity rows become `rows`",
    before: "PanelEntityRow per item in a section, with or without PanelRows and within",
    after: "rows on the section, the wrappers gone",
    why: "PanelEntityRow is gone. Put the id in a Sheet.Section's rows. The sheet already lists the first entity field's entities when it holds two or more, so delete a section that lists only those.",
    example: {
      lang: "tsx",
      before:
        '<Sheet.Section label={t("porch.lights")}>\n  <For each={lights()}>{(e) => <PanelEntityRow entityId={e().id} within={name()} />}</For>\n</Sheet.Section>',
      after: '<Sheet.Section label={t("porch.lights")} rows={lights()} />',
    },
    names: [{ module: SDK, names: ["PanelEntityRow", "PanelRows"] }],
  },
  {
    id: "C-choice",
    kind: "fix",
    family: "C",
    title: "Pickers become `Widget.Choice`",
    before: "ToggleGroup, Select, SwatchPicker, Tabs",
    after: "listed, Widget.Choice named",
    why: "Use <Widget.Choice label options={[{ value, label, icon?, swatch? }]} value onChange />; pair it with <Show> for panes.",
    example: {
      lang: "tsx",
      before:
        '<ToggleGroup value={mode()} onChange={setMode}>\n  <ToggleGroupItem value="day">{t("w.day")}</ToggleGroupItem>\n  <ToggleGroupItem value="night">{t("w.night")}</ToggleGroupItem>\n</ToggleGroup>',
      after:
        '<Widget.Choice label={t("w.mode")} value={mode()} onChange={setMode}\n  options={[{ value: "day", label: t("w.day") }, { value: "night", label: t("w.night") }]} />',
    },
    names: [
      {
        module: SDK,
        names: [
          "Select",
          "SelectContent",
          "SelectItem",
          "SelectTrigger",
          "SelectValue",
          "SwatchPicker",
          "Tabs",
          "TabsContent",
          "TabsList",
          "TabsTrigger",
          "ToggleGroup",
          "ToggleGroupItem",
        ],
      },
    ],
  },
  {
    id: "C-action",
    kind: "fix",
    family: "C",
    title: "Buttons become `Widget.Action`",
    before: "Button, ButtonGroup, Toggle",
    after: "Widget.Action",
    why: "Widget.Action draws your text as its label in the SDK look.",
    example: {
      lang: "tsx",
      before: '<Button onClick={go}>{t("w.go")}</Button>',
      after: '<Widget.Action run={go}>{t("w.go")}</Widget.Action>',
    },
    names: [{ module: SDK, names: ["Button", "ButtonGroup", "Toggle"] }],
  },
  {
    id: "C-widget-css",
    kind: "fix",
    family: "C",
    title: "Style your own class names",
    before: "glasshome-widget-* and glasshome-sheet-* classes",
    after: "listed",
    why: "Part class names leave the contract in SDK 2. Style a class of your own: Widget.Head, Hero, Backdrop and Layer take `class`, the Hero's value takes `valueClass`, and Widget.Controls takes `wide` and `keep` for its row.",
    example: {
      lang: "css",
      before: ".glasshome-widget-head { gap: 4px; }",
      after: ".porch-head { gap: 4px; }",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
