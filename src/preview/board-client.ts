import { type BoardFrame, boardFrames, type BoardRequest, type ShotListEntry } from "./board";

const READY = [
  "data-harness-ready",
  "data-harness-crash",
  "data-harness-error",
  "data-harness-stopped",
  "data-harness-examples",
];

const params = new URLSearchParams(location.search);
const request: BoardRequest = {
  themes: (params.get("theme") ?? "light,dark")
    .split(",")
    .filter((t): t is "light" | "dark" => t === "light" || t === "dark"),
  sizes: (params.get("sizes") ?? "")
    .split(",")
    .map((s) => /^(\d+)x(\d+)$/.exec(s))
    .flatMap((m) => (m?.[1] && m[2] ? [{ width: Number(m[1]), height: Number(m[2]) }] : [])),
  examples: (params.get("example") ?? "")
    .split(",")
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 0),
};

function settled(frame: HTMLIFrameElement): Promise<HTMLElement> {
  return new Promise((resolve) => {
    const attach = () => {
      const root = frame.contentDocument?.documentElement;
      if (!root) return;
      const done = () =>
        READY.slice(0, 4).some((name) => root.hasAttribute(name)) ? root : undefined;
      const now = done();
      if (now) {
        resolve(now);
        return;
      }
      const observer = new MutationObserver(() => {
        const found = done();
        if (!found) return;
        observer.disconnect();
        resolve(found);
      });
      observer.observe(root, { attributes: true, attributeFilter: READY });
    };
    frame.addEventListener("load", attach, { once: true });
  });
}

function crashText(root: HTMLElement): string | undefined {
  const d = root.dataset;
  return d.harnessCrash ?? d.harnessStopped ?? d.harnessError;
}

function frameUrl(stageQuery: string, frame: BoardFrame): string {
  const q = new URLSearchParams(stageQuery);
  q.set("ex", String(frame.ex));
  q.set("theme", frame.theme);
  if (frame.box) {
    q.set("pw", String(frame.box.width));
    q.set("ph", String(frame.box.height));
  }
  return `/index.html?${q}`;
}

async function drawFrame(
  column: Element,
  stageQuery: string,
  frame: BoardFrame,
  generation: number,
  current: () => number,
): Promise<void> {
  const figure = document.createElement("figure");
  const iframe = document.createElement("iframe");
  iframe.className = "frame";
  iframe.title = `${frame.label} (${frame.theme})`;
  iframe.style.width = "0";
  iframe.style.height = "0";
  const caption = document.createElement("figcaption");
  caption.textContent = `${frame.label} · ${frame.theme}${frame.box ? ` · ${frame.box.width}x${frame.box.height}` : ""}`;
  figure.append(iframe, caption);
  column.append(figure);
  const ready = settled(iframe);
  iframe.src = frameUrl(stageQuery, frame);
  const root = await ready;
  if (generation !== current()) {
    figure.remove();
    return;
  }
  const crash = crashText(root);
  if (crash) {
    const note = document.createElement("div");
    note.className = "crash";
    note.textContent = crash;
    iframe.replaceWith(note);
    return;
  }
  const stage = iframe.contentDocument?.getElementById("stage")?.getBoundingClientRect();
  if (stage) {
    iframe.style.width = `${Math.ceil(stage.width)}px`;
    iframe.style.height = `${Math.ceil(stage.height)}px`;
  }
  const background = iframe.contentDocument?.body
    ? getComputedStyle(iframe.contentDocument.body).backgroundColor
    : "";
  if (background && background !== "rgba(0, 0, 0, 0)") figure.style.background = background;
}

interface Board {
  section: HTMLElement;
  generation: number;
}

async function drawWidget(board: Board): Promise<void> {
  const { section } = board;
  const generation = ++board.generation;
  const stageQuery = section.dataset.stageQuery ?? "";
  const probe = section.querySelector<HTMLIFrameElement>("iframe.probe");
  if (!probe) return;
  const ready = settled(probe);
  probe.src = `/index.html?${stageQuery}`;
  const root = await ready;
  if (generation !== board.generation) return;
  for (const column of section.querySelectorAll(".col")) column.replaceChildren();
  const crash = crashText(root);
  if (crash) {
    for (const column of section.querySelectorAll(".col")) {
      const note = document.createElement("div");
      note.className = "crash";
      note.textContent = crash;
      column.append(note);
    }
    return;
  }
  const examples: ShotListEntry[] = JSON.parse(root.dataset.harnessExamples ?? "[]");
  const name = section.dataset.widget ?? "";
  const shown = examples.length > 0 ? examples : [{ size: { w: 0, h: 0 } }];
  const frames = boardFrames(name, shown, request);
  await Promise.all(
    frames.map((frame) => {
      const column = section.querySelector(`.col.${frame.theme}`);
      return column
        ? drawFrame(column, stageQuery, frame, generation, () => board.generation)
        : undefined;
    }),
  );
}

async function showFindings(sections: Map<string, Board>, names: string[]): Promise<string[]> {
  const res = await fetch("/findings.json");
  const findings: Record<string, string[]> = await res.json();
  const clean: string[] = [];
  for (const name of names) {
    const pre = sections.get(name)?.section.querySelector<HTMLElement>("pre.findings");
    const lines = findings[name] ?? [];
    if (pre) {
      pre.textContent = lines.join("\n");
      pre.hidden = lines.length === 0;
    }
    if (lines.length === 0) clean.push(name);
  }
  return clean;
}

const sections = new Map<string, Board>();
for (const section of document.querySelectorAll<HTMLElement>("section[data-widget]")) {
  const name = section.dataset.widget;
  if (name) sections.set(name, { section, generation: 0 });
}
for (const board of sections.values()) void drawWidget(board);

new EventSource("/events").addEventListener("rebuilt", (event) => {
  const names: string[] = JSON.parse((event as MessageEvent<string>).data);
  void showFindings(sections, names).then((clean) => {
    for (const name of clean) {
      const board = sections.get(name);
      if (board) void drawWidget(board);
    }
  });
});
