import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { assertExampleSetup, assertWidgetSdk, fetchStage, pickStageGuest } from "./stage";

const FILES: Record<string, string> = { "stage.js": "export {}", "assets/a.css": "a{}" };
const SHA = "0".repeat(64);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let dash: ReturnType<typeof Bun.serve> | undefined;
let fileHits = 0;
const roots: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "stage-test-"));
  roots.push(dir);
  return dir;
}

function serveManifest(manifest: unknown, bodies: Record<string, string> = FILES) {
  void dash?.stop(true);
  dash = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname.replace(/^\/stage\//, "");
      if (path === "manifest.json") return Response.json(manifest);
      fileHits++;
      const body = bodies[path];
      return body === undefined ? new Response("no", { status: 404 }) : new Response(body);
    },
  });
}

function serve(tampered: Record<string, string>) {
  const files = Object.fromEntries(Object.entries(FILES).map(([p, t]) => [p, sha(t)]));
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files }, { ...FILES, ...tampered });
}

const url = () => dash?.url.href ?? "";

afterEach(async () => {
  await dash?.stop(true);
  dash = undefined;
  fileHits = 0;
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a file that differs from the manifest is refused", async () => {
  serve({ "stage.js": "tampered" });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow(
    "stage.js: sha-256 differs from the manifest",
  );
});

test("a verified stage is cached; the second run reads only the manifest", async () => {
  serve({});
  const root = tmp();
  const first = await fetchStage(url(), root, "^1.0.0");
  expect(first.from).toBe("network");
  fileHits = 0;
  expect((await fetchStage(url(), root, "^1.0.0")).from).toBe("cache");
  expect(fileHits).toBe(0);
});

test("offline, the cached stage still runs and says so", async () => {
  serve({});
  const root = tmp();
  const home = url();
  await fetchStage(home, root, "^1.0.0");
  await dash?.stop(true);
  const notes: string[] = [];
  const offline = await fetchStage(home, root, "^1.0.0", (line) => notes.push(line));
  expect(offline.from).toBe("cache");
  expect(notes.join("\n")).toContain("1.30.0");
});

test("offline with nothing cached is refused", async () => {
  serve({});
  const home = url();
  await dash?.stop(true);
  await expect(fetchStage(home, tmp(), "^1.0.0")).rejects.toThrow("no stage is cached");
});

test("a path that leaves the stage, a newer stage or another SDK is refused", async () => {
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files: { "../x": SHA } });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("../x");
  serveManifest({ stageVersion: 2, sdkVersion: "1.30.0", files: {} });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("upgrade @glasshome/widget-cli");
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files: {} });
  await expect(fetchStage(url(), tmp(), "^2.0.0")).rejects.toThrow("1.30.0");
});

test("a stage that runs both SDK majors serves a widget of either", async () => {
  serveManifest({
    stageVersion: 1,
    sdkVersion: "1.30.0",
    sdkVersions: { 1: "1.30.0", 2: "2.0.0" },
    files: {},
  });
  const stage = await fetchStage(url(), tmp(), "^2.0.0");
  expect(() => assertWidgetSdk(stage, "climate", "^2.0.0")).not.toThrow();
  expect(() => assertWidgetSdk(stage, "legacy", "^1.0.0")).not.toThrow();
  expect(() => assertWidgetSdk(stage, "future", "^3.0.0")).toThrow("1.30.0 and 2.0.0");
});

test("the parameters a stage lists are kept from the network and the cache; an older stage lists none", async () => {
  const files = Object.fromEntries(Object.entries(FILES).map(([p, t]) => [p, sha(t)]));
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", params: ["src", "files"], files });
  const root = tmp();
  expect([...(await fetchStage(url(), root, "^1.0.0")).params]).toEqual(["src", "files"]);
  expect([...(await fetchStage(url(), root, "^1.0.0")).params]).toEqual(["src", "files"]);
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files });
  expect((await fetchStage(url(), tmp(), "^1.0.0")).params.size).toBe(0);
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", params: "files", files });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("parameters");
});

test("a cached file edited on disk is fetched again", async () => {
  serve({});
  const root = tmp();
  const first = await fetchStage(url(), root, "^1.0.0");
  await Bun.write(join(first.dir, "stage.js"), "edited");
  const again = await fetchStage(url(), root, "^1.0.0");
  expect(again.from).toBe("network");
  expect(await Bun.file(join(again.dir, "stage.js")).text()).toBe(FILES["stage.js"]);
});

test("plain http is refused except on loopback", async () => {
  await expect(fetchStage("http://home.lan:3124", tmp(), "^1.0.0")).rejects.toThrow("https");
});

test("a dash that redirects to another origin is refused, never followed", async () => {
  const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({}) });
  try {
    dash = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.redirect(`${elsewhere.url.href}stage/manifest.json`, 302),
    });
    await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("redirected");
  } finally {
    await elsewhere.stop(true);
  }
});

test("a body past the cap is cut off while it streams", async () => {
  dash = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(256 * 1024));
          },
        }),
      ),
  });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("larger than the stage allows");
});

test("paths that differ only in case are refused", async () => {
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files: { "A.js": SHA, "a.js": SHA } });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("collides");
});

test("a cached entry whose manifest is not the one its folder names is not trusted", async () => {
  serve({});
  const root = tmp();
  const first = await fetchStage(url(), root, "^1.0.0");
  const other = { stageVersion: 1, sdkVersion: "1.30.0", files: {} };
  await Bun.write(join(first.dir, "manifest.json"), JSON.stringify(other));
  expect((await fetchStage(url(), root, "^1.0.0")).from).toBe("network");
});

test("two first runs at once both end with the verified stage", async () => {
  serve({});
  const root = tmp();
  const [a, b] = await Promise.all([
    fetchStage(url(), root, "^1.0.0"),
    fetchStage(url(), root, "^1.0.0"),
  ]);
  expect(a.dir).toBe(b.dir);
  expect(await Bun.file(join(a.dir, "stage.js")).text()).toBe(FILES["stage.js"]);
});

test("the guest is the one of the range's lowest major", () => {
  const both = { sdkVersion: "1.36.1", sdkVersions: { 1: "1.36.1", 2: "2.0.0" } as const };
  expect(pickStageGuest(both, "^2.0.0")).toEqual({ ok: true, major: 2 });
  expect(pickStageGuest(both, "^1.30.0")).toEqual({ ok: true, major: 1 });
  expect(
    pickStageGuest({ sdkVersion: "2.0.0-rc.1", sdkVersions: { 2: "2.0.0-rc.1" } }, "^2.0.0"),
  ).toEqual({ ok: true, major: 2 });
});

test("an open range is judged by the guest the stage mounts it in", () => {
  const both = { sdkVersion: "1.36.1", sdkVersions: { 1: "1.36.1", 2: "2.0.0" } as const };
  expect(pickStageGuest(both, ">=1.40.0").ok).toBe(false);
  expect(pickStageGuest(both, ">=1.30.0")).toEqual({ ok: true, major: 1 });
});

test("a stage with no guest of the widget's major refuses and names --dash", () => {
  expect(pickStageGuest({ sdkVersion: "1.36.1", sdkVersions: { 1: "1.36.1" } }, "^2.0.0")).toEqual({
    ok: false,
    refusal: {
      code: "stage_no_guest",
      message: "The stage serves widget SDK 1.36.1; this widget needs ^2.0.0.",
      next: "Run against a Dash 1.6 home: bun widget dev --dash <url>",
    },
  });
});

test("a stage without sdkVersions is one guest of its own major", () => {
  expect(pickStageGuest({ sdkVersion: "1.30.0" }, "^1.0.0")).toEqual({ ok: true, major: 1 });
});

test("the features a stage lists are kept; a list of something other than names is refused", async () => {
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", features: ["example-setup"], files: {} });
  expect([...(await fetchStage(url(), tmp(), "^1.0.0")).features]).toEqual(["example-setup"]);
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", features: "example-setup", files: {} });
  await expect(fetchStage(url(), tmp(), "^1.0.0")).rejects.toThrow("features");
});

test("an older stage refuses examples that set time or state, and names --dash", async () => {
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files: {} });
  const stage = await fetchStage(url(), tmp(), "^1.0.0");
  const posed = [{ state: { "cover.garage_door": "open" } }];
  expect(() => assertExampleSetup(stage, "area", posed)).toThrow(
    "area: this home's stage cannot set an example's time or device states. Run against a newer home: bun widget dev --dash <url>",
  );
  expect(() => assertExampleSetup(stage, "area", [{ at: "2026-06-21T23:00:00Z" }])).toThrow(
    "--dash",
  );
});

test("an older stage still previews examples without time or state; a newer stage takes both", async () => {
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", files: {} });
  const old = await fetchStage(url(), tmp(), "^1.0.0");
  expect(() => assertExampleSetup(old, "area", [{}, { state: {} }])).not.toThrow();
  serveManifest({ stageVersion: 1, sdkVersion: "1.30.0", features: ["example-setup"], files: {} });
  const fresh = await fetchStage(url(), tmp(), "^1.0.0");
  const posed = [{ at: "2026-06-21T23:00:00Z", state: { "cover.garage_door": "open" } }];
  expect(() => assertExampleSetup(fresh, "area", posed)).not.toThrow();
});
