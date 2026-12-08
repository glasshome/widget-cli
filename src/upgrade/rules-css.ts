import type { UpgradeRule } from "./rule-type";

export const C_CSS_RULES = [
  {
    id: "C-css-vars",
    kind: "fix",
    family: "C",
    title: "Renamed and hidden CSS variables",
    before: "var(--kb-popper-anchor-width), data-kb-top-layer, a name SDK 2 hides",
    after: "listed with the name that replaces it",
    why: "--kb-popper-anchor-width is now --popover-anchor-width.",
    example: {
      lang: "css",
      before: ".pop { width: var(--kb-popper-anchor-width); }",
      after: ".pop { width: var(--popover-anchor-width); }",
    },
    names: [],
  },
] as const satisfies readonly UpgradeRule[];
