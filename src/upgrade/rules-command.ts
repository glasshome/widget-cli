import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_COMMAND_RULES = [
  {
    id: "C-confirm",
    kind: "fix",
    family: "C",
    title: "`useConfirm` becomes the press command",
    before: "useConfirm around a press, confirmed and confirm props",
    after: 'useEntityCommand(target, "press"), the props deleted',
    why: "Read go.done(key) from the press command.",
    example: {
      lang: "tsx",
      before:
        'const confirm = useConfirm();\nconst go = useEntityCommand({ send: () => confirm.run(() => ctx.callService("scene", "turn_on", {}, { entity_id: props.config.entity })) });\n<Widget.Action icon="mdi:play" confirm run={go} />',
      after:
        'const go = useEntityCommand(() => props.config.entity, "press");\n<Widget.Action icon="mdi:play" run={go} />',
    },
    names: [{ module: SDK, names: ["useConfirm"] }],
  },
  {
    id: "C-entity-command-options",
    kind: "fix",
    family: "C",
    title: "`useEntityCommand` takes target and command",
    before: "useEntityCommand({ reported, send, arrived })",
    after: "listed",
    why: 'useEntityCommand takes (target, command): useEntityCommand(() => id, "level").',
    example: {
      lang: "tsx",
      before:
        "const level = useEntityCommand({ reported: () => lamp()?.level, send: (v) => setLevel(v), arrived: (v) => lamp()?.level === v });",
      after: 'const level = useEntityCommand(() => props.config.entity, "level");',
    },
    names: NONE,
  },
  {
    id: "C-command",
    kind: "fix",
    family: "C",
    title: "Service calls become commands",
    before: "ctx.callService(domain, service, data, { entity_id })",
    after: "entity.run(value) on a useEntityCommand",
    why: "Check the command: useEntityCommand sends it through the host, which checks the grant by command.",
    example: {
      lang: "tsx",
      before:
        'const ctx = useWidgetContext();\nconst flip = () => ctx.callService("light", "toggle", {}, { entity_id: props.config.entity });',
      after:
        'const entity = useEntityCommand(() => props.config.entity, "power");\nconst flip = () => entity.run(!entity.value());',
    },
    names: [{ module: SDK, names: ["useService"] }],
  },
  {
    id: "C-service-shortcuts",
    kind: "fix",
    family: "C",
    title: "`useToggle` and friends become commands",
    before: "useTurnOn, useTurnOff, useToggle, useService().turnOn",
    after: "entity.run(true), entity.run(false), entity.run(!entity.value())",
    why: "The entity id is read inside the handler. Hoist useEntityCommand(target, command) into the component body, with the command its kind takes: power for a light or switch, press for a scene or script. Then call run(true), run(false) or run(!entity.value()), or run() for press.",
    example: {
      lang: "tsx",
      before:
        'const toggle = useToggle();\n<button onClick={() => toggle(props.config.entity)}>{t("porch.flip")}</button>',
      after:
        'const entity = useEntityCommand(() => props.config.entity, "power");\n<button onClick={() => entity.run(!entity.value())}>{t("porch.flip")}</button>',
    },
    names: [{ module: SDK, names: ["useService", "useToggle", "useTurnOff", "useTurnOn"] }],
  },
] as const satisfies readonly UpgradeRule[];
