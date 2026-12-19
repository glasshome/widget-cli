import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_TILE_RULES = [
  {
    id: "C-tile",
    kind: "fix",
    family: "C",
    title: "Sheet backdrop comes from `Widget.Backdrop`",
    before: "tile={{ icon, tone, backdrop }} on WidgetDialog",
    after: "tile deleted, the backdrop on Widget.Backdrop",
    why: "The sheet wears the widget's Backdrop. Add <Widget.Backdrop src={...} /> to show the image.",
    example: {
      lang: "tsx",
      before:
        "<Widget><Widget.Head /></Widget>\n<WidgetDialog {...dialogProps} tile={{ backdrop: url() }} />",
      after: "<Widget><Widget.Backdrop src={url()} /><Widget.Head /></Widget>",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];

export const C_HEAD_RULES = [
  {
    id: "C-tone",
    kind: "fix",
    family: "C",
    title: "`color` and `accent` become `tone`",
    before: "color, accent and colorTo on Widget",
    after: "tone and toneTo",
    why: "Widget takes one tone: color and accent together have no single meaning. Pass the tone you want.",
    example: {
      lang: "tsx",
      before: "<Widget color={c()}>",
      after: "<Widget tone={c()}>",
    },
    names: NONE,
  },
  {
    id: "C-head-facts",
    kind: "check",
    family: "C",
    title: "The Head fills itself in",
    before: "icon, name, count and homeName that repeat the Head's defaults",
    after: "<Widget.Head />",
    why: "The Head's name falls to the home's name, then the area, then the one entity, then the manifest name. The rewrite is listed so you can check it keeps the name you showed.",
    example: {
      lang: "tsx",
      before:
        '<Widget.Head icon="mdi:door" name={props.config.title || ents()[0]?.name || "Porch"} count={props.config.entities.length} />',
      after: "<Widget.Head />",
    },
    names: NONE,
  },
  {
    id: "C-glyph",
    kind: "fix",
    family: "C",
    title: "`Widget.Glyph` folds into the Head",
    before: "<Widget.Glyph> beside <Widget.Head>",
    after: "glyph on Widget.Head",
    why: "Widget.Glyph is gone. Pass its icon as glyph on the one Widget.Head beside it.",
    example: {
      lang: "tsx",
      before: '<Widget.Head icon="mdi:lamp" /><Widget.Glyph icon="mdi:bulb" />',
      after: '<Widget.Head icon="mdi:lamp" glyph="mdi:bulb" />',
    },
    names: [{ module: SDK, names: ["WidgetGlyph"] }],
  },
  {
    id: "C-active",
    kind: "fix",
    family: "C",
    title: "The Head reads `active` itself",
    before: "active on Widget.Head or Widget that says what the Head says",
    after: "the prop deleted, a differing one moved onto the Head",
    why: "The Head reads active from the first entity's on state; a cover counts as on unless closed.",
    example: {
      lang: "tsx",
      before: "<Widget.Head active={isEntityActive(light())} />",
      after: "<Widget.Head />",
    },
    names: NONE,
  },
  {
    id: "C-content",
    kind: "fix",
    family: "C",
    title: "`Widget.Content` folds into `<Widget>`",
    before: "<Widget.Content>, or bare children on <Widget>",
    after: "class and tone on Widget, bare children in Widget.Layer",
    why: "Widget.Content's tone amber replaced the Widget's tone blue.",
    example: {
      lang: "tsx",
      before:
        '<Widget tone="blue"><Widget.Content tone="amber"><Widget.Head /></Widget.Content></Widget>',
      after: '<Widget tone="amber"><Widget.Head /></Widget>',
    },
    names: [{ module: SDK, names: ["WidgetContent"] }],
  },
] as const satisfies readonly UpgradeRule[];
