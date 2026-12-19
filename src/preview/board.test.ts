import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { BOARD_CSP, boardEvent, boardFrames, boardFrameUrl, boardHtml } from "./board";
import { STAGE_CSP, startStageServer } from "./stage-server";

const dist = mkdtempSync(join(tmpdir(), "board-"));
mkdirSync(join(dist, "hello"));
writeFileSync(join(dist, "hello", "index.js"), "export default 1");
let server: ReturnType<typeof startStageServer>;

beforeAll(() => {
  server = startStageServer({
    files: new Map([["index.html", new TextEncoder().encode("<html>")]]),
    distDir: dist,
    widgets: ["hello"],
    manifestPath: () => join(dist, "none.json"),
    board: [{ name: "hello", stageQuery: "src=%2Fdist%2Fhello%2Findex.js&ex=-1&theme=light" }],
  });
});

afterAll(async () => {
  await server.stop();
  rmSync(dist, { recursive: true, force: true });
});

test("a frame per example and theme, and per size when sizes are given", () => {
  expect(
    boardFrames("porch", [{ label: "Evening", size: { w: 2, h: 2 } }], {
      themes: ["light", "dark"],
      sizes: [],
      examples: [],
    }),
  ).toEqual([
    { label: "Evening", theme: "light", ex: 0 },
    { label: "Evening", theme: "dark", ex: 0 },
  ]);
  expect(
    boardFrames(
      "porch",
      [
        { label: "A", size: { w: 1, h: 1 } },
        { label: "B", size: { w: 2, h: 2 } },
      ],
      { themes: ["dark"], sizes: [{ width: 150, height: 156 }], examples: [1] },
    ),
  ).toEqual([{ label: "B", theme: "dark", ex: 1, box: { width: 150, height: 156 } }]);
});

test("a rebuilt event names the widgets", () => {
  expect(boardEvent(["porch"])).toBe('event: rebuilt\ndata: ["porch"]\n\n');
});

test("the page carries one hidden stage frame per widget and escapes what it prints", () => {
  const html = boardHtml([{ name: "a<b", stageQuery: 'x="1"&ex=-1' }]);
  expect(html).toContain('data-widget="a&lt;b"');
  expect(html).toContain('data-stage-query="x=&quot;1&quot;&amp;ex=-1"');
  expect(html).not.toContain("a<b");
});

test("the board page has its own policy and the stage page keeps the stage's", async () => {
  const res = await fetch(`${server.origin}/board.html`);
  expect(res.headers.get("content-security-policy")).toBe(BOARD_CSP);
  const body = await res.text();
  expect(body).toContain('<script src="/board.js"');
  expect(body).toContain('data-widget="hello"');
  expect((await fetch(`${server.origin}/index.html`)).headers.get("content-security-policy")).toBe(
    STAGE_CSP,
  );
});

test("the board script is built for the browser and imports nothing at run time", async () => {
  const res = await fetch(`${server.origin}/board.js`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toBe(BOARD_CSP);
  const code = await res.text();
  expect(code).toContain("EventSource");
  expect(code).not.toMatch(/^import /m);
});

test("a rebuild reaches the open event stream and its findings are served", async () => {
  const events = (await fetch(`${server.origin}/events`)).body?.getReader();
  server.rebuilt(["hello"], ["error  src/hello/index.tsx  boom"]);
  const decoder = new TextDecoder();
  expect(decoder.decode((await events?.read())?.value)).toBe(": open\n\n");
  expect(decoder.decode((await events?.read())?.value)).toBe('event: rebuilt\ndata: ["hello"]\n\n');
  expect(await (await fetch(`${server.origin}/findings.json`)).json()).toEqual({
    hello: ["error  src/hello/index.tsx  boom"],
  });
  server.rebuilt(["hello"]);
  expect(await (await fetch(`${server.origin}/findings.json`)).json()).toEqual({ hello: [] });
  await events?.cancel();
});

test("a board frame carries the sheet, time, config and services the page was opened with", () => {
  const page = new URLSearchParams(
    "sheet=controls&at=2026-06-15T21:00:00.000Z&cfg=e30&svc=a.b%7Cc",
  );
  const url = new URL(
    boardFrameUrl("src=x&ex=-1&theme=light", { label: "A", theme: "dark", ex: 1 }, page),
    "http://b",
  );
  expect(url.searchParams.get("sheet")).toBe("controls");
  expect(url.searchParams.get("at")).toBe("2026-06-15T21:00:00.000Z");
  expect(url.searchParams.get("cfg")).toBe("e30");
  expect(url.searchParams.getAll("svc")).toEqual(["a.b|c"]);
  expect([url.searchParams.get("ex"), url.searchParams.get("theme")]).toEqual(["1", "dark"]);
});

test("a frame carries its example's time onto the stage", () => {
  const [frame] = boardFrames(
    "area",
    [{ label: "Night", size: { w: 3, h: 3 }, at: "2026-06-21T23:00:00Z" }],
    { themes: ["dark"], sizes: [], examples: [] },
  );
  expect(frame).toEqual({ label: "Night", theme: "dark", ex: 0, at: "2026-06-21T23:00:00Z" });
  if (!frame) throw new Error("no frame");
  const url = new URL(boardFrameUrl("src=x&ex=-1", frame, new URLSearchParams()), "http://b");
  expect(url.searchParams.getAll("at")).toEqual(["2026-06-21T23:00:00Z"]);
});

test("the page's --at beats the frame's own time", () => {
  const frame = { label: "Night", theme: "dark" as const, ex: 0, at: "2026-06-21T23:00:00Z" };
  const page = new URLSearchParams("at=2026-06-15T21:00:00.000Z");
  const url = new URL(boardFrameUrl("src=x&ex=-1", frame, page), "http://b");
  expect(url.searchParams.getAll("at")).toEqual(["2026-06-15T21:00:00.000Z"]);
});
