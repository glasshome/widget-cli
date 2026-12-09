import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_GESTURE_RULES = [
  {
    id: "C-widget-gestures",
    kind: "fix",
    family: "C",
    title: "Tap, hold and slide become props",
    before: "useWidgetGestures config passed as gestures={g}",
    after: "tap, hold and slide on <Widget>",
    why: "<Widget> holds after its own delay; your 500 ms delay is gone.",
    example: {
      lang: "tsx",
      before:
        "const g = useWidgetGestures(() => ({ tap: toggle, hold: { action: showInfo, delay: 500 } }));\nreturn <Widget gestures={g}><Widget.Head /></Widget>;",
      after: "return <Widget tap={toggle} hold={showInfo}><Widget.Head /></Widget>;",
    },
    names: [{ module: SDK, names: ["useWidgetGestures"] }],
  },
  {
    id: "C-slide-fill",
    kind: "fix",
    family: "C",
    title: "The slide draws its own fill",
    before: "Widget.SliderFill beside slide, or none",
    after: "the fill deleted; a slide with no fill listed",
    why: "<Widget> draws the slide's fill itself. If your widget draws its own, pass slideFill={false} on <Widget>.",
    example: {
      lang: "tsx",
      before:
        "<Widget slide={{ value: level(), onChange: setLevel }}><Widget.SliderFill value={level()} isDragging={dragging()} /></Widget>",
      after: "<Widget slide={{ value: level(), onChange: setLevel }}></Widget>",
    },
    names: NONE,
  },
  {
    id: "C-slide-pace",
    kind: "fix",
    family: "C",
    title: "Slide timers go",
    before: "setTimeout in a slide's onChange, activationDelay",
    after: "activationDelay deleted, the timer listed",
    why: "<Widget> paces a slide itself, once per 400 ms and once on release. Pass slide={command}, or onCommit for the final value.",
    example: {
      lang: "tsx",
      before:
        "let timer: ReturnType<typeof setTimeout>;\n<Widget slide={{ value: level(), onChange: (v) => { clearTimeout(timer); timer = setTimeout(() => send(v), 300); } }}>",
      after:
        'const level = useEntityCommand(() => props.config.entity, "level");\n<Widget slide={level}>',
    },
    names: NONE,
  },
  {
    id: "C-gesture-shapes",
    kind: "fix",
    family: "C",
    title: "Slide and hold take the `<Widget>` shapes",
    before: "slide min and max, a sheet row's slide label, hold: { action }",
    after: "range: { min, max }, the label listed, hold: action",
    why: "A slide reads its bounds from range: { min, max, step }. Move min and max into range where the slide is built.",
    example: {
      lang: "tsx",
      before:
        "const g = useWidgetGestures(() => ({ hold: { action: show }, slide: { value: t(), onChange: setT, min: 16, max: 30 } }));",
      after:
        "const g = useWidgetGestures(() => ({ hold: show, slide: { value: t(), onChange: setT, range: { min: 16, max: 30 } } }));",
    },
    names: NONE,
  },
] as const satisfies readonly UpgradeRule[];
