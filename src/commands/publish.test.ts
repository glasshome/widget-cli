import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createManualClock } from "@glasshome/widget-contract/clock";
import { PublishRequestSchema } from "@glasshome/widget-contract";
import { copyWidget, runCopy, setPackageName } from "../../test-fixtures/run-copy";
import { exitCode } from "../cli/report";
import { HUB_DEADLINE_MS } from "../utils/hub-fetch";
import { type PublishDeps, type PublishOptions, runPublish } from "./publish";

interface FixtureHubOptions {
  refuse?: { status: number; body: unknown };
  assign?: string;
  withUploads?: boolean;
  stall?: () => void;
}

const dirs: string[] = [];
let hubs: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => {
  for (const hub of hubs) void hub.stop(true);
  hubs = [];
  sessions.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function copyOf(name: string): string {
  const dir = runCopy(name);
  dirs.push(dir);
  const files = join(dir, "src/hello/files");
  rmSync(join(files, "note.txt"), { force: true });
  writeFileSync(join(files, "hero.png"), "png");
  return dir;
}

function fixtureHub(options: FixtureHubOptions = {}) {
  const requests: Record<string, unknown>[] = [];
  const confirms: Record<string, unknown>[] = [];
  const uploaded: Record<string, string> = {};
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/widgets/dash-releases") {
        return Response.json([
          {
            version: "2.0.0",
            stage: "stable",
            date: "2026-12-01",
            widgetSdk: "2.0.1",
            ui: "2.0.1",
            syncLayer: "1.0.0",
          },
        ]);
      }
      if (req.method === "PUT") {
        uploaded[decodeURIComponent(url.pathname.slice("/upload/".length))] = await req.text();
        return new Response(null, { status: 200 });
      }
      if (url.pathname !== "/api/widgets/publish") return new Response("no", { status: 404 });
      const body = (await req.json()) as { action: string; files?: { path: string }[] };
      if (body.action === "confirm") {
        confirms.push(body);
        return Response.json({ success: true, bundleUrl: `${url.origin}/cdn/index.js` });
      }
      requests.push(body);
      if (options.stall) {
        options.stall();
        return new Promise<Response>((resolve) =>
          req.signal.addEventListener("abort", () => resolve(new Response(null, { status: 499 }))),
        );
      }
      if (options.refuse)
        return Response.json(options.refuse.body, { status: options.refuse.status });
      const sidecars = (body.files ?? []).filter(
        (f) => f.path !== "index.js" && f.path !== "index.css",
      );
      return Response.json({
        uploadUrl: `${url.origin}/upload/index.js`,
        cssUploadUrl: `${url.origin}/upload/index.css`,
        cdnUrl: `${url.origin}/cdn/index.js`,
        widgetId: "w",
        versionId: "v1",
        version: options.assign ?? "1.0.0",
        ...(options.withUploads === false
          ? {}
          : {
              uploads: Object.fromEntries(
                sidecars.map((f) => [f.path, `${url.origin}/upload/${encodeURIComponent(f.path)}`]),
              ),
            }),
      });
    },
  });
  hubs.push(server);
  const origin = `http://localhost:${server.port}`;
  return { url: origin, requests, confirms, uploaded };
}

const sessions = new Set<string>();

function signIn(hubUrl: string): void {
  sessions.add(hubUrl);
}

function deps(overrides: Partial<PublishDeps> = {}): PublishDeps {
  return {
    isTTY: false,
    say: () => {},
    login: async () => {
      throw new Error("no login expected");
    },
    storedHub: () => undefined,
    legacyLogin: () => false,
    storedToken: async (hubUrl) => (sessions.has(hubUrl) ? "t" : null),
    renewToken: async () => null,
    forgetLogin: (hubUrl) => {
      sessions.delete(hubUrl);
    },
    chooseBump: async () => null,
    confirm: async () => true,
    ...overrides,
  };
}

async function publish(
  dir: string,
  hub: { url: string },
  options: PublishOptions = {},
  d = deps(),
) {
  signIn(hub.url);
  return runPublish(dir, { hub: hub.url, ...options }, d);
}

const paths = (body: Record<string, unknown> | undefined) =>
  ((body?.files ?? []) as { path: string }[]).map((file) => file.path);

function treeHash(dir: string): string {
  const hash = createHash("sha256");
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else hash.update(path).update(readFileSync(path));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

test("publish sends bump and no version, reads the built manifest and leaves src untouched", async () => {
  const dir = copyOf("one-widget");
  const before = treeHash(join(dir, "src"));
  const hub = fixtureHub({ assign: "1.0.0" });
  const result = await publish(dir, hub, { name: "hello", bump: "major", scope: "glasshome" });
  expect(result.refusal).toBeUndefined();
  expect(exitCode(result)).toBe(0);
  const [request] = hub.requests;
  expect(PublishRequestSchema.safeParse(request).success).toBe(true);
  expect(request?.bump).toBe("major");
  expect("version" in (request ?? {})).toBe(false);
  expect(paths(request)).toEqual(["index.js", "index.css", "files/hero.png", "locales/en.json"]);
  const built = JSON.parse(readFileSync(join(dir, "dist/hello/manifest.json"), "utf8"));
  expect(request?.manifest).toEqual(built);
  expect(treeHash(join(dir, "src"))).toBe(before);
  expect(Object.keys(hub.uploaded).sort()).toEqual([
    "files/hero.png",
    "index.css",
    "index.js",
    "locales/en.json",
  ]);
  expect(paths(hub.confirms[0])).toEqual(["files/hero.png", "locales/en.json"]);
});

test("a repeat version exits 1 with already_published", async () => {
  const hub = fixtureHub({
    refuse: { status: 409, body: { code: "already_published", detail: "1.0.0" } },
  });
  const result = await publish(copyOf("one-widget"), hub, {
    name: "hello",
    bump: "patch",
    scope: "glasshome",
  });
  expect(result.refusal).toEqual({
    code: "already_published",
    message: "1.0.0 is already on the Hub.",
  });
  expect(exitCode(result)).toBe(1);
});

test("a Hub that wants a migrate step names the step above the last published version", async () => {
  const hub = fixtureHub({
    refuse: { status: 409, body: { code: "migrate_step_required", detail: "4 format:removed" } },
  });
  const result = await publish(copyOf("one-widget"), hub, { bump: "patch", scope: "glasshome" });
  expect(result.refusal?.next).toBe(
    "Add migrate step 4 to defineWidget, one above the version you last published (3).",
  );
});

test("one widget in a scoped package needs neither --name nor --scope", async () => {
  const dir = copyOf("one-widget");
  setPackageName(dir, "@ada/one-widget");
  const hub = fixtureHub({ assign: "1.0.0" });
  const result = await publish(dir, hub, { bump: "patch" });
  expect(result.refusal).toBeUndefined();
  expect(hub.requests[0]).toMatchObject({ scope: "ada", name: "hello" });
});

test("no scope anywhere refuses before the Hub is asked", async () => {
  const hub = fixtureHub();
  const result = await publish(copyOf("one-widget"), hub, { bump: "patch" });
  expect(result.refusal).toEqual({
    code: "missing_scope",
    message: "This package has no scope and --scope is not set.",
    next: "Name the package @<scope>/<name>, or pass --scope <scope>",
  });
  expect(hub.requests).toEqual([]);
});

test("two widgets and no --name refuses", async () => {
  const dir = copyOf("one-widget");
  copyWidget(dir, "hello", "porch");
  const result = await publish(dir, fixtureHub(), { bump: "patch", scope: "ada" });
  expect(result.refusal).toEqual({
    code: "name_required",
    message: "This project holds 2 widgets: hello, porch.",
    next: "Pass --name <widget>",
  });
});

test("publish lints only the widget it publishes", async () => {
  const dir = copyOf("one-widget");
  copyWidget(dir, "hello", "porch");
  const porch = join(dir, "src/porch/index.tsx");
  writeFileSync(
    porch,
    `${readFileSync(porch, "utf8")}export const stored = () => localStorage.length;\n`,
  );
  const hub = fixtureHub();
  const result = await publish(dir, hub, { name: "hello", bump: "patch", scope: "ada" });
  expect(result.refusal).toBeUndefined();
  expect(hub.requests).toHaveLength(1);
  expect(result.items.filter((item) => item.file.includes("porch"))).toEqual([]);
});

test("no --bump without a terminal refuses, and a terminal asks for it", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub({ assign: "1.1.0" });
  const refused = await publish(dir, hub, { scope: "ada" });
  expect(refused.refusal).toEqual({
    code: "missing_flag_no_tty",
    message: "--bump is required when stdin is not a terminal.",
  });
  const asked = await publish(
    dir,
    hub,
    { scope: "ada" },
    deps({ isTTY: true, chooseBump: async () => "minor" }),
  );
  expect(asked.refusal).toBeUndefined();
  expect(hub.requests[0]?.bump).toBe("minor");
});

test("a bump that is no bump refuses, keep included", async () => {
  const result = await publish(copyOf("one-widget"), fixtureHub(), { bump: "keep", scope: "ada" });
  expect(result.refusal?.code).toBe("invalid_bump");
});

test("--min-sdk raises the floor in dist and the request, and below the floor refuses", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub();
  const raised = await publish(dir, hub, { bump: "patch", scope: "ada", minSdk: "^2.0.1" });
  expect(raised.refusal).toBeUndefined();
  expect((hub.requests[0]?.manifest as { sdkVersion: string } | undefined)?.sdkVersion).toBe(
    "^2.0.1",
  );
  expect(JSON.parse(readFileSync(join(dir, "dist/hello/manifest.json"), "utf8")).sdkVersion).toBe(
    "^2.0.1",
  );

  const low = await publish(copyOf("one-widget"), fixtureHub(), {
    bump: "patch",
    scope: "ada",
    minSdk: "^1.0.0",
  });
  expect(low.refusal?.code).toBe("min_sdk_below_floor");
});

test("a build error exits 1 and never reaches the Hub", async () => {
  const dir = copyOf("one-widget");
  writeFileSync(
    join(dir, "src/hello/index.tsx"),
    `${readFileSync(join(dir, "src/hello/index.tsx"), "utf8")}export const k = () => useTranslation().t("missing");\n`,
  );
  const hub = fixtureHub();
  const result = await publish(dir, hub, { bump: "patch", scope: "ada" });
  expect(exitCode(result)).toBe(1);
  expect(result.items.map((item) => item.rule)).toContain("CHECK-t-key");
  expect(hub.requests).toEqual([]);
});

test("no stored login runs the login once, and --re-auth runs it again", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub();
  let logins = 0;
  const login = async (hubUrl: string) => {
    logins += 1;
    signIn(hubUrl);
  };
  const options = { hub: hub.url, bump: "patch", scope: "ada" } as const;
  const first = await runPublish(dir, options, deps({ login }));
  expect(first.refusal).toBeUndefined();
  expect(logins).toBe(1);
  await runPublish(dir, options, deps({ login }));
  expect(logins).toBe(1);
  await runPublish(dir, { ...options, reAuth: true }, deps({ login }));
  expect(logins).toBe(2);
});

test("a legacy login refuses with legacy_login naming --re-auth, and --re-auth replaces it", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub();
  const options = { hub: hub.url, bump: "patch", scope: "ada" } as const;
  const refused = await runPublish(dir, options, deps({ legacyLogin: () => true }));
  expect(refused.refusal?.code).toBe("legacy_login");
  expect(refused.refusal?.next).toContain("publish --re-auth");
  expect(hub.requests).toEqual([]);
  const login = async (hubUrl: string) => signIn(hubUrl);
  const renewed = await runPublish(
    dir,
    { ...options, reAuth: true },
    deps({ legacyLogin: () => true, login }),
  );
  expect(renewed.refusal).toBeUndefined();
});

test("a stored local Hub login says which Hub the publish goes to", async () => {
  const dir = copyOf("one-widget");
  const said: string[] = [];
  const result = await runPublish(
    dir,
    { name: "missing" },
    deps({ storedHub: () => "http://localhost:4321", say: (line) => said.push(line) }),
  );
  expect(said).toContain(
    "Your stored login is for http://localhost:4321; publishing to https://glasshome.app. Pass --hub to choose.",
  );
  expect(result.refusal?.code).toBe("widget_not_found");
});

test("a failed login refuses with auth_failed", async () => {
  const hub = fixtureHub();
  const result = await runPublish(
    copyOf("one-widget"),
    { hub: hub.url, bump: "patch", scope: "ada" },
    deps({ login: async () => Promise.reject(new Error("browser closed")) }),
  );
  expect(result.refusal).toEqual({ code: "auth_failed", message: "browser closed" });
});

test("a Hub that answers without uploads stops the publish before any upload", async () => {
  const hub = fixtureHub({ withUploads: false });
  const result = await publish(copyOf("one-widget"), hub, { bump: "patch", scope: "ada" });
  expect(result.refusal?.code).toBe("upload_failed");
  expect(hub.uploaded).toEqual({});
  expect(hub.confirms).toEqual([]);
});

test("a Hub that stalls the publish request ends in hub_timeout naming the step", async () => {
  const clock = createManualClock();
  let arrived = () => {};
  const asked = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const hub = fixtureHub({ stall: arrived });
  const running = publish(
    copyOf("one-widget"),
    hub,
    { bump: "patch", scope: "ada" },
    deps({ clock }),
  );
  await asked;
  await clock.advance(HUB_DEADLINE_MS);
  const result = await running;
  expect(result.refusal).toMatchObject({ code: "hub_timeout" });
  expect(result.refusal?.message).toContain("asking to publish");
  expect(exitCode(result)).toBe(1);
});

test("--notes sends the release notes, and no flag sends no key", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub();
  const options = { bump: "patch", scope: "ada" };
  await publish(dir, hub, { ...options, notes: " Rain by the hour.\n" });
  await publish(dir, hub, options);
  expect(hub.requests[0]?.releaseNotes).toBe("Rain by the hour.");
  expect(hub.requests[1]).toBeDefined();
  expect("releaseNotes" in (hub.requests[1] ?? {})).toBe(false);
});

test("--notes-file sends what the file holds", async () => {
  const dir = copyOf("one-widget");
  const notesFile = join(dir, "NOTES.md");
  writeFileSync(notesFile, "Rain by the hour.\n\nFaster start.\n");
  const hub = fixtureHub();
  await publish(dir, hub, { bump: "patch", scope: "ada", notesFile });
  expect(hub.requests[0]?.releaseNotes).toBe("Rain by the hour.\n\nFaster start.");
});

test("notes that cannot be sent refuse before anything is built", async () => {
  const dir = copyOf("one-widget");
  const hub = fixtureHub();
  const refusalOf = async (options: PublishOptions) => {
    const result = await publish(dir, hub, { bump: "patch", scope: "ada", ...options });
    return [result.refusal?.code, result.refusal?.message];
  };
  expect(await refusalOf({ notes: "New", notesFile: "NOTES.md" })).toEqual([
    "flag_value_refused",
    "--notes and --notes-file both name the release notes.",
  ]);
  expect(await refusalOf({ notesFile: join(dir, "missing.md") })).toEqual([
    "flag_value_refused",
    `--notes-file cannot read ${join(dir, "missing.md")}.`,
  ]);
  const wrongLength = "Release notes run from 1 to 4000 characters.";
  for (const notes of ["", "  ", "a".repeat(4001)]) {
    expect(await refusalOf({ notes })).toEqual(["flag_value_refused", wrongLength]);
  }
  expect(hub.requests).toEqual([]);
  expect(existsSync(join(dir, "dist"))).toBe(false);
});

test("a Hub that knows no release notes says to publish without them, and nothing is uploaded", async () => {
  const unknownKey = {
    error: 'invalid body: Unrecognized key: "releaseNotes"',
    code: "invalid_body",
  };
  const hub = fixtureHub({ refuse: { status: 400, body: unknownKey } });
  const options = { bump: "patch", scope: "ada", notes: "Rain by the hour." };
  const result = await publish(copyOf("one-widget"), hub, options);
  expect(result.refusal).toEqual({
    code: "invalid_body",
    message: "This Hub does not take release notes yet. Publish again without --notes.",
  });
  expect(hub.uploaded).toEqual({});
  expect(hub.confirms).toEqual([]);
});

test("another body refusal keeps the Hub's words when notes were sent", async () => {
  const body = { error: "invalid body: displayName: Too long", code: "invalid_body" };
  const hub = fixtureHub({ refuse: { status: 400, body } });
  const options = { bump: "patch", scope: "ada", notes: "Rain by the hour." };
  const result = await publish(copyOf("one-widget"), hub, options);
  expect(result.refusal).toEqual({ code: "invalid_body", message: body.error });
});
