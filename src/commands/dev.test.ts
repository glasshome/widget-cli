import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createManualClock } from "@glasshome/widget-contract/clock";
import { runCopy } from "../../test-fixtures/run-copy";
import { UPGRADE_LINE } from "../cli/names";
import { exitCode } from "../cli/report";
import { storeHostToken } from "../utils/auth";
import { createRebuildQueue, devVersion, openBoard, runDev, uploadWidget } from "./dev";

interface Registered {
  version: string;
  manifestJson: string;
}

const TOKEN_EXPIRES = Date.UTC(2100, 0, 1);
const cleanup: string[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
let home: string;
const realHome = process.env.HOME;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dev-home-"));
  cleanup.push(home);
  process.env.HOME = home;
});

afterEach(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  void server?.stop(true);
  server = undefined;
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixtureDash(options: { deviceAuth: 200 | 401 }) {
  const registered: Registered[] = [];
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/api/auth/device/code") {
        if (options.deviceAuth === 401) return new Response("no", { status: 401 });
        return Response.json({
          device_code: "d",
          user_code: "U",
          verification_uri: "http://x",
          expires_in: 60,
          interval: 0,
        });
      }
      if (path === "/api/auth/get-session") {
        return options.deviceAuth === 200
          ? Response.json({ session: { id: "s" } })
          : new Response("no", { status: 401 });
      }
      if (path === "/trpc/widget.register") {
        registered.push((await req.json()) as Registered);
        return Response.json({ result: { data: null } });
      }
      if (path === "/trpc/appConfig.get")
        return Response.json({ result: { data: { devMode: true } } });
      return new Response("ok");
    },
  });
  const url = `http://localhost:${server.port}`;
  if (options.deviceAuth === 200) storeHostToken(`localhost:${server.port}`, "tok", TOKEN_EXPIRES);
  return { url, registered };
}

function projectCopy(): string {
  const dir = runCopy("one-widget");
  cleanup.push(dir);
  return dir;
}

test("device auth failure exits 1", async () => {
  const dash = fixtureDash({ deviceAuth: 401 });
  const result = await runDev(projectCopy(), { dash: dash.url });
  expect(result.refusal?.code).toBe("auth_failed");
  expect(exitCode(result)).toBe(1);
});

test("changes within 150 ms rebuild once", async () => {
  const clock = createManualClock();
  const calls: string[][] = [];
  const queue = createRebuildQueue(clock, async (names) => {
    calls.push(names);
  });
  queue.changed("a");
  await clock.advance(50);
  queue.changed("b");
  await clock.advance(149);
  expect(calls).toEqual([]);
  await clock.advance(1);
  expect(calls).toEqual([["a", "b"]]);
});

test("a change during a rebuild runs one more pass after it", async () => {
  const clock = createManualClock();
  const calls: string[][] = [];
  let release: () => void = () => {};
  const queue = createRebuildQueue(clock, (names) => {
    calls.push(names);
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  queue.changed("a");
  await clock.advance(150);
  queue.changed("b");
  await clock.advance(150);
  expect(calls).toEqual([["a"]]);
  release();
  await Promise.resolve();
  await Promise.resolve();
  expect(calls).toEqual([["a"], ["b"]]);
  release();
});

test("dev refuses an SDK 1 project with the upgrade line", async () => {
  const dir = projectCopy();
  const sdk = join(dir, "node_modules/@glasshome/widget-sdk");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({ name: "@glasshome/widget-sdk", version: "1.36.1" }),
  );
  const result = await runDev(dir, { once: true });
  expect(result.refusal?.code).toBe("sdk_major_unsupported");
  expect(result.refusal?.next).toBe(UPGRADE_LINE);
});

test("a rebuild that throws is reported and the next change still rebuilds", async () => {
  const clock = createManualClock();
  const calls: string[][] = [];
  const queue = createRebuildQueue(clock, async (names) => {
    calls.push(names);
    if (calls.length === 1) throw new Error("boom");
  });
  queue.changed("a");
  await clock.advance(150);
  await Promise.resolve();
  queue.changed("b");
  await clock.advance(150);
  expect(calls).toEqual([["a"], ["b"]]);
});

test("the dev version is the bundle's hash", () => {
  expect(devVersion(new TextEncoder().encode("x"))).toBe("0.0.0-dev.h2d711642");
});

test("register sends the built manifest with the dev version", async () => {
  const dash = fixtureDash({ deviceAuth: 200 });
  const result = await runDev(projectCopy(), { dash: dash.url, once: true });
  expect(exitCode(result)).not.toBe(1);
  const sent = dash.registered[0];
  expect(sent).toBeDefined();
  if (!sent) return;
  const manifest = JSON.parse(sent.manifestJson) as { version: string; name: string };
  expect(manifest.version).toBe(sent.version);
  expect(manifest.name).toBe("Hello");
  expect(sent.version).toMatch(/^0\.0\.0-dev\.h[0-9a-f]{8}$/);
});

test("without --dash it builds locally and talks to no dashboard", async () => {
  const dir = projectCopy();
  const result = await runDev(dir, { once: true });
  expect(exitCode(result)).not.toBe(1);
  expect(await Bun.file(join(dir, "dist/hello/manifest.json")).exists()).toBe(true);
});

describe("uploadWidget", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "dev-upload-"));
    cleanup.push(root);
    mkdirSync(join(root, "dist", "climate", "locales"), { recursive: true });
    writeFileSync(join(root, "dist", "climate", "index.js"), "export default 1;");
    writeFileSync(
      join(root, "dist", "climate", "manifest.json"),
      JSON.stringify({ name: "Climate", sdkVersion: "^2.0.0" }),
    );
    writeFileSync(join(root, "dist", "climate", "locales", "en.json"), '{"hi":"Hello"}');
    writeFileSync(join(root, "dist", "climate", "locales", "fr.json"), '{"hi":"Bonjour"}');
    const calls: { path: string; type: string | null; body: string }[] = [];
    let registered = false;
    let failLocale: string | null = null;
    let localeRoute = true;
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        calls.push({ path, type: req.headers.get("content-type"), body: await req.text() });
        if (path === "/trpc/widget.register") {
          registered = true;
          return Response.json({ result: { data: null } });
        }
        if (path.includes("/locales/")) {
          if (!localeRoute) return new Response("Not Found", { status: 404 });
          if (!registered) return new Response("not registered", { status: 404 });
          if (failLocale) {
            return Response.json(
              { error: "refused", kind: "invalid", reason: failLocale },
              { status: 400 },
            );
          }
        }
        return new Response("ok");
      },
    });
    return {
      cwd: root,
      url: `http://localhost:${server.port}`,
      calls,
      fail: (reason: string) => void (failLocale = reason),
      withoutLocaleRoute: () => void (localeRoute = false),
    };
  }
  const climate = { name: "climate" };

  test("posts bundle, register and each locale as JSON", async () => {
    const { cwd, url, calls } = setup();
    await uploadWidget(url, cwd, climate, "tok");
    expect(calls.map((c) => c.path)).toEqual([
      "/bundles/local/local/climate",
      "/trpc/widget.register",
      "/bundles/local/local/climate/locales/en",
      "/bundles/local/local/climate/locales/fr",
    ]);
    const fr = calls[3];
    expect(fr?.type).toBe("application/json");
    expect(fr?.body).toBe('{"hi":"Bonjour"}');
  });

  test("a locale edited between pushes is the one posted after re-register", async () => {
    const { cwd, url, calls } = setup();
    await uploadWidget(url, cwd, climate, "tok");
    writeFileSync(join(cwd, "dist", "climate", "locales", "fr.json"), '{"hi":"Salut"}');
    calls.length = 0;
    await uploadWidget(url, cwd, climate, "tok");
    expect(calls.map((c) => c.path)[1]).toBe("/trpc/widget.register");
    expect(calls.at(-1)?.body).toBe('{"hi":"Salut"}');
  });

  test("a refused catalog names the server's reason", async () => {
    const { cwd, url, fail } = setup();
    fail("too-large");
    await expect(uploadWidget(url, cwd, climate, "tok")).rejects.toThrow(/HTTP 400.*too-large/);
  });

  test("a dash with no locale route takes the widget once and is never asked for catalogs again", async () => {
    const { cwd, url, calls, withoutLocaleRoute } = setup();
    withoutLocaleRoute();
    await uploadWidget(url, cwd, climate, "tok");
    expect(calls.map((c) => c.path)).toEqual([
      "/bundles/local/local/climate",
      "/trpc/widget.register",
      "/bundles/local/local/climate/locales/en",
    ]);
    calls.length = 0;
    await uploadWidget(url, cwd, climate, "tok");
    expect(calls.map((c) => c.path)).toEqual([
      "/bundles/local/local/climate",
      "/trpc/widget.register",
    ]);
  });
});

test("the board opens in a browser only from a terminal outside CI, and a failed opener is no error", async () => {
  const opened: string[] = [];
  const open = async (url: string) => void opened.push(url);
  expect(await openBoard("http://b", { tty: true, ci: undefined, open })).toBe(true);
  expect(await openBoard("http://b", { tty: false, ci: undefined, open })).toBe(false);
  expect(await openBoard("http://b", { tty: true, ci: "1", open })).toBe(false);
  expect(opened).toEqual(["http://b"]);
  const broken = async () => {
    throw new Error("no opener");
  };
  expect(await openBoard("http://b", { tty: true, ci: undefined, open: broken })).toBe(false);
});
