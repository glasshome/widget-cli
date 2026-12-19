import type { UpgradeRule } from "./rule-type";

const NONE = [] as const;

export const SDK_IMPORT_RULES = [
  {
    id: "SDK-locale",
    kind: "check",
    family: "SDK",
    title: "Locale comes from `useTranslation`",
    before: "useLocale()",
    after: "const { locale } = useTranslation()",
    why: "locale now follows the member's language, where useLocale read the home's. Numbers and dates change format for a member whose language differs from the home's.",
    example: {
      lang: "tsx",
      before: "const locale = useLocale();",
      after: "const { locale } = useTranslation();",
    },
    names: [{ module: "@glasshome/widget-sdk", names: ["useLocale"] }],
  },
  {
    id: "SDK-dims",
    kind: "mech",
    family: "SDK",
    title: "`dimensions` becomes `size`",
    before: "ctx.dimensions()",
    after: "ctx.size()",
    why: "",
    example: {
      lang: "tsx",
      before: "const w = () => ctx.dimensions().width;",
      after: "const w = () => ctx.size().width;",
    },
    names: [{ module: "@glasshome/widget-sdk", names: ["useWidgetContext"] }],
  },
  {
    id: "SDK-camera",
    kind: "fix",
    family: "SDK",
    title: "Camera calls become `Widget.Camera`",
    before: "getStream, startWebRtcSession and the other WebRTC calls",
    after: "listed",
    why: "Use <Widget.Camera entity={camera()} /> with camera from useEntity.",
    example: {
      lang: "tsx",
      before: 'import { getStream, startWebRtcSession } from "@glasshome/widget-sdk";',
      after:
        "const camera = useEntity(() => props.config.camera);\n<Widget.Camera entity={camera()} />",
    },
    names: [
      {
        module: "@glasshome/widget-sdk",
        names: ["getStream", "startWebRtcSession", "getWebRtcClientConfig", "sendWebRtcCandidate"],
      },
    ],
  },
  {
    id: "SDK-ui-import",
    kind: "fix",
    family: "SDK",
    title: "`@glasshome/ui` imports leave",
    before: "from @glasshome/ui or @glasshome/ui/solid",
    after: "from @glasshome/widget-sdk where the SDK serves the name, the rest listed",
    why: "A widget imports nothing from @glasshome/ui. A name the SDK serves moves to the SDK import; the upgrade report names what replaces each of the others.",
    example: {
      lang: "tsx",
      before: 'import { Icon } from "@glasshome/ui/solid";',
      after: 'import { Icon } from "@glasshome/widget-sdk";',
    },
    names: [
      { module: "@glasshome/ui", names: "*" },
      { module: "@glasshome/ui/solid", names: "*" },
    ],
  },
  {
    id: "SDK-sync-import",
    kind: "fix",
    family: "SDK",
    title: "Sync-layer imports move to the SDK",
    before: "from @glasshome/sync-layer",
    after: "from @glasshome/widget-sdk where the SDK serves the name",
    why: "A widget imports nothing from @glasshome/sync-layer. The SDK serves the same hooks.",
    example: {
      lang: "tsx",
      before: 'import { useEntity } from "@glasshome/sync-layer/solid";',
      after: 'import { useEntity } from "@glasshome/widget-sdk";',
    },
    names: [
      { module: "@glasshome/sync-layer", names: "*" },
      { module: "@glasshome/sync-layer/solid", names: "*" },
    ],
  },
  {
    id: "SDK-iconify",
    kind: "mech",
    family: "SDK",
    title: "`iconify-icon` becomes `Icon`",
    before: "<iconify-icon />",
    after: "<Icon />",
    why: "",
    example: {
      lang: "tsx",
      before: '<iconify-icon icon="mdi:lamp" />',
      after: '<Icon icon="mdi:lamp" />',
    },
    names: NONE,
  },
  {
    id: "SDK-withheld",
    kind: "fix",
    family: "SDK",
    title: "Solid names widgets cannot import",
    before: "an import the guest withholds",
    after: "listed with the reason",
    why: "useHead is withheld from widgets (page-assets).",
    example: {
      lang: "tsx",
      before: 'import { useHead } from "@solidjs/web";\nuseHead(fontLink);',
      after: "// the import and the call are deleted",
    },
    names: [
      { module: "@solidjs/web", names: "*" },
      { module: "solid-js", names: "*" },
    ],
  },
  {
    id: "SDK-spline",
    kind: "mech",
    family: "SDK",
    title: "Spline helper moves into your widget",
    before: "monotoneCubicPath from the SDK",
    after: "monotone-cubic-path.ts beside the file, imported from there",
    why: "",
    example: {
      lang: "tsx",
      before: 'import { monotoneCubicPath } from "@glasshome/widget-sdk";',
      after: 'import { monotoneCubicPath } from "./monotone-cubic-path";',
    },
    names: [{ module: "@glasshome/widget-sdk", names: ["monotoneCubicPath"] }],
  },
] as const satisfies readonly UpgradeRule[];
