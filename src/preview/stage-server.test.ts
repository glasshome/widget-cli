import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { STAGE_CSP, startStageServer } from "./stage-server";

const dist = mkdtempSync(join(tmpdir(), "stage-server-"));
mkdirSync(join(dist, "w"));
writeFileSync(join(dist, "w", "index.js"), "export default 1");
mkdirSync(join(dist, "w", "chunks"));
writeFileSync(join(dist, "w", "chunks", "lazy-ab12.js"), "export default 2");
let server: ReturnType<typeof startStageServer>;

beforeAll(() => {
  server = startStageServer({
    files: new Map([
      ["index.html", new TextEncoder().encode("<html>")],
      ["assets/a.wasm", new Uint8Array([0])],
    ]),
    distDir: dist,
    widgets: ["w"],
    manifestPath: () => join(dist, "none.json"),
  });
});

afterAll(async () => {
  await server.stop();
  rmSync(dist, { recursive: true, force: true });
});

test("every response carries the CLI's own policy, whatever the stage page says", async () => {
  for (const path of [
    "/index.html",
    "/assets/a.wasm",
    "/dist/w/index.js",
    "/nope",
    "/iconify/mdi.json?icons=home",
  ]) {
    const res = await fetch(`${server.origin}${path}`);
    expect(res.headers.get("content-security-policy")).toBe(STAGE_CSP);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  }
});

test("files are served with their type, and only the listed ones", async () => {
  expect((await fetch(`${server.origin}/index.html`)).headers.get("content-type")).toContain(
    "text/html",
  );
  expect((await fetch(`${server.origin}/assets/a.wasm`)).headers.get("content-type")).toBe(
    "application/wasm",
  );
  expect((await fetch(`${server.origin}/assets/../../etc/passwd`)).status).toBe(404);
  expect((await fetch(`${server.origin}/dist/w/index.js`)).status).toBe(200);
  expect((await fetch(`${server.origin}/dist/other/index.js`)).status).toBe(404);
});

test("a request that names another host is refused", async () => {
  const port = new URL(server.origin).port;
  const res = await fetch(`${server.origin}/index.html`, {
    headers: { Host: `evil.test:${port}` },
  });
  expect(res.status).toBe(403);
});

test("icons answer the dash route's contract", async () => {
  const res = await fetch(`${server.origin}/iconify/mdi.json?icons=home`);
  expect(((await res.json()) as { icons: Record<string, unknown> }).icons.home).toBeDefined();
});

test("a widget's chunks are served beside its bundle, and nothing else under chunks", async () => {
  const chunk = await fetch(`${server.origin}/dist/w/chunks/lazy-ab12.js`);
  expect(chunk.status).toBe(200);
  expect(await chunk.text()).toBe("export default 2");
  expect((await fetch(`${server.origin}/dist/w/chunks/missing.js`)).status).toBe(404);
  expect((await fetch(`${server.origin}/dist/other/chunks/lazy-ab12.js`)).status).toBe(404);
  expect((await fetch(`${server.origin}/dist/w/chunks/..%2Findex.js`)).status).toBe(404);
  for (const escape of ["..", "%2e%2e"]) {
    expect(await rawStatus(`/dist/w/chunks/${escape}/${escape}/${escape}/package.json`)).toBe(404);
  }
});

async function rawStatus(path: string): Promise<number> {
  const { port } = new URL(server.origin);
  let reply = "";
  const done = Promise.withResolvers<void>();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port: Number(port),
    socket: {
      open(s) {
        s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
      },
      data(_s, chunk) {
        reply += chunk.toString();
      },
      close() {
        done.resolve();
      },
    },
  });
  await done.promise;
  socket.end();
  return Number(/^HTTP\/1\.1 (\d+)/.exec(reply)?.[1]);
}
