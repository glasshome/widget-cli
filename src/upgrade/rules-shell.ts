import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_SHELL_RULES = [
  {
    id: "C-variant",
    kind: "check",
    family: "C",
    title: "`variant` goes",
    before: '<Widget variant="plain">',
    after: "<Widget>",
    why: "One frosted shell in SDK 2; the plain look is gone.",
    example: {
      lang: "tsx",
      before: '<Widget variant="plain"><Widget.Head /></Widget>',
      after: "<Widget><Widget.Head /></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-dead-props",
    kind: "mech",
    family: "C",
    title: "Unused `Widget` props go",
    before: "onDelete and isEditMode on Widget",
    after: "deleted",
    why: "",
    example: {
      lang: "tsx",
      before: "<Widget onDelete={remove} isEditMode={edit()}>",
      after: "<Widget>",
    },
    names: NONE,
  },
  {
    id: "C-gestures-ref",
    kind: "fix",
    family: "C",
    title: "Gestures bind through one ref",
    before: "g.bindElement, g.onPointer* and g.dispose",
    after: "ref={g}",
    why: "The ref binds the pointer, key and hold handlers itself; check that your own handlers still run beside it.",
    example: {
      lang: "tsx",
      before:
        "<div ref={g.bindElement} onPointerDown={(e) => { drag.start(e); g.onPointerDown(e); }} onPointerUp={g.onPointerUp}>",
      after: "<div ref={g} onPointerDown={(e) => drag.start(e)}>",
    },
    names: NONE,
  },
  {
    id: "C-widget-x",
    kind: "mech",
    family: "C",
    title: "Flat part names become `Widget.` parts",
    before: "WidgetChip, WidgetSliderFill",
    after: "Widget.Chip, Widget.SliderFill",
    why: "",
    example: {
      lang: "tsx",
      before: "<WidgetChip>{n()}</WidgetChip>",
      after: "<Widget.Chip>{n()}</Widget.Chip>",
    },
    names: [
      {
        module: SDK,
        names: [
          "WidgetAction",
          "WidgetBackdrop",
          "WidgetChip",
          "WidgetChoice",
          "WidgetControls",
          "WidgetHead",
          "WidgetHero",
          "WidgetLayer",
          "WidgetSliderFill",
        ],
      },
    ],
  },
  {
    id: "C-status-value",
    kind: "fix",
    family: "C",
    title: "Head and Hero replace four parts",
    before: "Widget.Icon, Widget.Title, Widget.Status, Widget.Value",
    after: "Widget.Head and Widget.Hero",
    why: "Use Widget.Hero.",
    example: {
      lang: "tsx",
      before:
        '<Widget.Icon icon="mdi:lamp" /><Widget.Title>{name()}</Widget.Title><Widget.Status>{state()}</Widget.Status>\n<Widget.Value>{v()}</Widget.Value>',
      after:
        '<Widget.Head icon="mdi:lamp" name={name()} eyebrow={state()} />\n<Widget.Hero value={v()} />',
    },
    names: [{ module: SDK, names: ["WidgetIcon", "WidgetTitle", "WidgetStatus", "WidgetValue"] }],
  },
  {
    id: "C-ui-doors",
    kind: "fix",
    family: "C",
    title: "Section and close parts leave",
    before: "SectionIcon, SectionTitle, ResponsiveDialogClose",
    after: "listed with their SDK 2 door",
    why: "SectionIcon, SectionTitle and ResponsiveDialogClose leave. Sheet.Section draws the label, and the sheet closes itself.",
    example: {
      lang: "tsx",
      before: '<SectionTitle>{t("porch.lights")}</SectionTitle>\n<Rows />',
      after: '<Sheet.Section label={t("porch.lights")}><Rows /></Sheet.Section>',
    },
    names: [{ module: SDK, names: ["SectionIcon", "SectionTitle", "ResponsiveDialogClose"] }],
  },
] as const satisfies readonly UpgradeRule[];
