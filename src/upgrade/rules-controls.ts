import type { UpgradeRule } from "./rule-type";

const SDK = "@glasshome/widget-sdk";
const NONE = [] as const;

export const C_CONTROL_RULES = [
  {
    id: "C-own-control",
    kind: "fix",
    family: "C",
    title: "Custom-styled controls draw themselves",
    before: "a ui control with thumbColors, fillTone, class or style",
    after: "listed",
    why: "Widget.Control and Widget.Meter draw the SDK look. For another look, draw your own markup.",
    example: {
      lang: "tsx",
      before:
        '<Slider thumbColors={["#f80"]} fillTone="var(--warm)" class="h-8" value={[level()]} onChange={(v) => setLevel(v[0])} />',
      after:
        '<input type="range" class="warm-slider" min="0" max="100" value={level()}\n  onInput={(e) => setLevel(e.currentTarget.valueAsNumber)} />',
    },
    names: NONE,
  },
  {
    id: "C-color-value",
    kind: "fix",
    family: "C",
    title: "Colours are plain `h` and `s`",
    before: "parseColor values and Color reads",
    after: "{ h, s } objects",
    why: "Color leaves. Build the CSS colour from h and s: hsl(${h} 100% ${100 - s / 2}%).",
    example: {
      lang: "tsx",
      before:
        'const swatch = parseColor(`hsb(${h()}, ${s()}%, 100%)`);\nconst css = () => swatch.toString("css");',
      after: "const css = () => `hsl(${h()} 100% ${100 - s() / 2}%)`;",
    },
    names: [{ module: SDK, names: ["parseColor"] }],
  },
  {
    id: "C-chip",
    kind: "fix",
    family: "C",
    title: "`Badge` becomes `Widget.Chip`",
    before: "Badge, CountPill",
    after: "Widget.Chip",
    why: "Widget.Chip takes icon and tone and children. Draw this one by hand.",
    example: {
      lang: "tsx",
      before: "<Badge tone={t()}>{n()}</Badge>",
      after: "<Widget.Chip tone={t()}>{n()}</Widget.Chip>",
    },
    names: [{ module: SDK, names: ["Badge", "CountPill"] }],
  },
  {
    id: "C-meter",
    kind: "fix",
    family: "C",
    title: "`Progress` becomes `Widget.Meter`",
    before: "Progress with value, minValue, maxValue, tone",
    after: "Widget.Meter with value, range, tone",
    why: "Widget.Meter takes value, range and tone. Draw this one by hand.",
    example: {
      lang: "tsx",
      before: "<Progress value={v()} minValue={0} maxValue={60} tone={c()} />",
      after: "<Widget.Meter value={v()} range={{ min: 0, max: 60 }} tone={c()} />",
    },
    names: [{ module: SDK, names: ["Progress"] }],
  },
  {
    id: "C-stepper",
    kind: "fix",
    family: "C",
    title: "`Widget.Stepper` becomes `Widget.Control`",
    before: "Widget.Stepper with onStep",
    after: "Widget.Control with a command",
    why: "Widget.Stepper leaves. Use <Widget.Control label value onChange range /> for your own value.",
    example: {
      lang: "tsx",
      before: '<WidgetStepper label={t("w.count")} onStep={(d) => setCount(count() + d)} />',
      after:
        '<Widget.Control label={t("w.count")} value={count()} onChange={setCount} range={{ min: 0, max: 10 }} />',
    },
    names: [{ module: SDK, names: ["WidgetStepper"] }],
  },
  {
    id: "C-control",
    kind: "fix",
    family: "C",
    title: "Sliders and switches read a command",
    before: "Slider, Switch, ColorDisc, ColorSlider, ColorWheel, TemperatureBar",
    after: "listed with the control that replaces it",
    why: 'Use <Sheet.Control command={level} label /> in a sheet or <Widget.Control command={level} label /> on the face, with level = useEntityCommand(target, "level"); for your own value, <Widget.Control label value onChange onCommit range />.',
    example: {
      lang: "tsx",
      before:
        "<Slider value={[level()]} minValue={0} maxValue={100} onChangeEnd={(v) => turnOn({ brightness_pct: v[0] })} />",
      after:
        'const level = useEntityCommand(() => props.config.entity, "level");\n<Sheet.Control command={level} label={t("w.level")} />',
    },
    names: [
      {
        module: SDK,
        names: ["Slider", "Switch", "ColorDisc", "ColorSlider", "ColorWheel", "TemperatureBar"],
      },
    ],
  },
  {
    id: "C-input",
    kind: "fix",
    family: "C",
    title: "`Input` becomes `Widget.Input`",
    before: "<Input>",
    after: "listed",
    why: 'Use <Widget.Input type="date" label={t("<widget>.<field>")} value={day()} onChange={setDay} />.',
    example: {
      lang: "tsx",
      before: '<Input type="date" value={day()} onInput={(e) => setDay(e.currentTarget.value)} />',
      after: '<Widget.Input type="date" label={t("clock.day")} value={day()} onChange={setDay} />',
    },
    names: [{ module: SDK, names: ["Input"] }],
  },
  {
    id: "C-label",
    kind: "fix",
    family: "C",
    title: "`Label` becomes a `label` prop",
    before: "<Label>",
    after: "listed",
    why: "Label leaves. Pass the text as label on Widget.Input, Widget.Choice or Widget.Control.",
    example: {
      lang: "tsx",
      before:
        '<Label for="start">{t("clock.start")}</Label>\n<Input id="start" type="time" value={start()} onInput={(e) => setStart(e.currentTarget.value)} />',
      after:
        '<Widget.Input type="time" label={t("clock.start")} value={start()} onChange={setStart} />',
    },
    names: [{ module: SDK, names: ["Label"] }],
  },
  {
    id: "C-slides",
    kind: "fix",
    family: "C",
    title: "`Carousel` becomes `Widget.Slides`",
    before: "Carousel, CarouselContent, CarouselItem, CarouselDots",
    after: "listed",
    why: "Use <Widget.Slides items={photos()} autoplay={5000} dots>{(p) => <img src={p} />}</Widget.Slides>. Slides does not carry opts (loop, orientation) or plugins.",
    example: {
      lang: "tsx",
      before:
        "<Carousel opts={{ loop: true }} plugins={[Autoplay({ delay: 5000 })]}>\n  <CarouselContent><For each={photos()}>{(p) => <CarouselItem><img src={p} /></CarouselItem>}</For></CarouselContent>\n  <CarouselDots />\n</Carousel>",
      after:
        "<Widget.Slides items={photos()} autoplay={5000} dots>{(p) => <img src={p} />}</Widget.Slides>",
    },
    names: [
      {
        module: SDK,
        names: [
          "Carousel",
          "CarouselContent",
          "CarouselDots",
          "CarouselItem",
          "CarouselNext",
          "CarouselPrevious",
        ],
      },
    ],
  },
] as const satisfies readonly UpgradeRule[];
