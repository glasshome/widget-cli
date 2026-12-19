export type Theme = "light" | "dark";

export interface Box {
  width: number;
  height: number;
}

export interface ShotListEntry {
  label?: string;
  size: { w: number; h: number };
  at?: string;
}

export interface BoardRequest {
  themes: Theme[];
  sizes: Box[];
  examples: number[];
}

export interface BoardFrame {
  label: string;
  theme: Theme;
  ex: number;
  box?: Box;
  at?: string;
}

export const BOARD_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'";

export function boardFrames(
  widget: string,
  examples: ShotListEntry[],
  req: BoardRequest,
): BoardFrame[] {
  const indexes = req.examples.length > 0 ? req.examples : examples.map((_, i) => i);
  const boxes: (Box | undefined)[] = req.sizes.length > 0 ? req.sizes : [undefined];
  return indexes.flatMap((ex) =>
    req.themes.flatMap((theme) =>
      boxes.map((box) => {
        const at = examples[ex]?.at;
        return {
          label: examples[ex]?.label ?? `${widget} ${ex}`,
          theme,
          ex,
          ...(box ? { box } : {}),
          ...(at ? { at } : {}),
        };
      }),
    ),
  );
}

const CARRIED = ["sheet", "at", "cfg", "svc"] as const;

export function boardFrameUrl(
  stageQuery: string,
  frame: BoardFrame,
  page: URLSearchParams,
): string {
  const q = new URLSearchParams(stageQuery);
  q.set("ex", String(frame.ex));
  q.set("theme", frame.theme);
  if (frame.box) {
    q.set("pw", String(frame.box.width));
    q.set("ph", String(frame.box.height));
  }
  if (frame.at && !page.has("at")) q.set("at", frame.at);
  for (const key of CARRIED) for (const value of page.getAll(key)) q.append(key, value);
  return `/index.html?${q}`;
}

export function boardEvent(names: string[]): string {
  return `event: rebuilt\ndata: ${JSON.stringify(names)}\n\n`;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const STYLE = `
body{margin:0;padding:24px;font:14px system-ui,sans-serif;background:#f4f4f5;color:#18181b}
@media (prefers-color-scheme:dark){body{background:#0b0b0d;color:#f4f4f5}}
h2{margin:0 0 12px;font-size:16px}
section{margin-bottom:32px}
.probe{position:absolute;left:-9999px;width:600px;height:400px;border:0}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}
.col{display:flex;flex-wrap:wrap;gap:16px;padding:16px;border-radius:12px}
.col.light{background:#fff;color:#18181b}
.col.dark{background:#111114;color:#f4f4f5}
figure{margin:0}
figcaption{margin-top:6px;font-size:12px;opacity:.7}
iframe.frame{border:0;display:block}
pre{white-space:pre-wrap;margin:0 0 12px;padding:12px;border-radius:8px;background:#fee2e2;color:#7f1d1d}
pre[hidden]{display:none}
.crash{padding:12px;border-radius:8px;background:#fee2e2;color:#7f1d1d;font:12px ui-monospace,monospace}
`;

export function boardHtml(widgets: { name: string; stageQuery: string }[]): string {
  const sections = widgets
    .map(
      ({ name, stageQuery }) =>
        `<section data-widget="${escapeHtml(name)}" data-stage-query="${escapeHtml(stageQuery)}">` +
        `<h2>${escapeHtml(name)}</h2><pre class="findings" hidden></pre>` +
        `<div class="cols"><div class="col light"></div><div class="col dark"></div></div>` +
        `<iframe class="probe" tabindex="-1" aria-hidden="true" src="/index.html?${escapeHtml(stageQuery)}"></iframe>` +
        `</section>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Widget board</title><style>${STYLE}</style></head><body>${sections}<script src="/board.js" type="module"></script></body></html>`;
}
