import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_GROUP_RULES = [
  {
    id: "C-empty-state",
    kind: "fix",
    family: "C",
    title: "Empty state is one prop",
    before: "useWidgetEntityGroup and emptyState={group.emptyState()}",
    after: "empty={{ title, message }}, the hook deleted",
    why: "useWidgetEntityGroup is gone. Read the entities with useEntities(() => props.config.entities).",
    example: {
      lang: "tsx",
      before:
        'const group = useWidgetEntityGroup({ entityIds: () => props.config.entities, emptyStateConfig: { title: t("porch.none") } });\nreturn <Widget emptyState={group.emptyState()}><Widget.Chip>{group.entities().length}</Widget.Chip></Widget>;',
      after:
        'const entities = useEntities(() => props.config.entities);\nreturn <Widget empty={{ title: t("porch.none") }}><Widget.Chip>{entities().length}</Widget.Chip></Widget>;',
    },
    names: [{ module: SDK, names: ["useWidgetEntityGroup"] }],
  },
  {
    id: "C-debug-extras",
    kind: "fix",
    family: "C",
    title: "Debug takes extras only",
    before: "buildDebugData memo read by debugData, with or without an early return",
    after: "debug={extras} on Widget",
    why: "The SDK shows config and entities in the debug view. Pass only extras through debug.",
    example: {
      lang: "tsx",
      before:
        "const debug = createMemo(() => {\n  const ents = entities();\n  if (ents.length === 0) return undefined;\n  return buildDebugData(props.config, ents, { seen: n() });\n});\n<WidgetDialog {...dialogProps} debugData={debug()} />",
      after: "<Widget debug={{ seen: n() }}><Widget.Head /></Widget>",
    },
    names: [{ module: SDK, names: ["WidgetDebugData", "buildDebugData"] }],
  },
  {
    id: "C-group-rows",
    kind: "fix",
    family: "C",
    title: "The sheet lists entities itself",
    before: "Sheet.Section rows={props.config.<first entity field>}",
    after: "listed",
    why: "The sheet draws the first entity field's rows itself. Delete this section unless it adds something.",
    example: {
      lang: "tsx",
      before:
        '<Widget sheet={() => <Sheet.Section label={t("porch.lights")} rows={props.config.entities} />}><Widget.Head /></Widget>',
      after: "<Widget><Widget.Head /></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-title-field",
    kind: "fix",
    family: "C",
    title: "The name comes from dash",
    before: "field.title() in settings, props.config.title reads",
    after: "the field deleted, the reads listed",
    why: "The widget name comes from dash. Read widget.name() from useWidget() in the component, and bump configVersion with a migrate step that drops the stored title.",
    example: {
      lang: "tsx",
      before:
        'const settings = { title: field.title(), entities: field.entities("light") };\n<h2>{props.config.title}</h2>',
      after:
        'const settings = { entities: field.entities("light") };\nconst widget = useWidget();\n<h2>{widget.name()}</h2>\nmigrate: { 2: ({ title, ...config }) => config },',
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
