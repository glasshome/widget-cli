import { afterAll, afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeRuns, runCopy } from "../../test-fixtures/run-copy";

const BIN = join(import.meta.dir, "../../bin/cli.ts");

let home: string | undefined;
let hub: ReturnType<typeof Bun.serve> | undefined;

afterEach(() => {
  void hub?.stop(true);
  hub = undefined;
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

afterAll(removeRuns);

function fixtureHub() {
  const requests: { files?: { path: string }[] }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/widgets/cli-version") return Response.json({});
      if (url.pathname === "/api/widgets/scopes") {
        return Response.json({
          scopes: [{ name: "glasshome", type: "org", displayName: "GlassHome" }],
        });
      }
      if (url.pathname === "/api/widgets/dash-releases") return Response.json([]);
      requests.push((await req.json()) as { files?: { path: string }[] });
      return Response.json({ error: "already published" }, { status: 409 });
    },
  });
  hub = server;
  return { url: `http://localhost:${server.port}`, requests };
}

async function cli(dir: string, args: string[], hubUrl = "http://localhost:1") {
  home = mkdtempSync(join(tmpdir(), "build-paths-"));
  mkdirSync(join(home, ".glasshome"));
  writeFileSync(
    join(home, ".glasshome", "auth.json"),
    JSON.stringify({
      hub: {
        accessToken: "t",
        refreshToken: "r",
        expiresAt: Date.now() + 3_600_000,
        hubUrl,
        scope: "publish",
      },
      hosts: {},
    }),
  );
  const proc = Bun.spawn(["bun", BIN, "--dir", dir, ...args], {
    cwd: dir,
    env: { ...process.env, HOME: home, GLASSHOME_NO_UPDATE_NOTIFIER: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: stdout + stderr };
}

test("validate with no dist builds the catalogs", async () => {
  const dir = runCopy("scaffold-0x");
  const result = await cli(dir, ["validate"]);
  expect(result.output).toContain("Build complete");
  expect(result.exitCode).toBe(0);
  const catalog: Record<string, string> = JSON.parse(
    readFileSync(join(dir, "dist/hello/locales/en.json"), "utf-8"),
  );
  const authored = Object.entries(catalog).filter(([key]) => !key.startsWith("manifest."));
  expect(Object.fromEntries(authored)).toEqual({ "hello.title": "Hello" });
}, 120_000);

test("publish sends the catalog a vite-only build skipped", async () => {
  const dir = runCopy("scaffold-0x");
  const server = fixtureHub();
  await cli(
    dir,
    [
      "publish",
      server.url,
      "--name",
      "hello",
      "--bump",
      "patch",
      "--scope",
      "glasshome",
      "--allow-prerelease-dash",
    ],
    server.url,
  );
  expect(server.requests[0]?.files?.map((f) => f.path)).toEqual(["locales/en.json"]);
}, 120_000);

test("validate with no dist and a failing build exits 1 with its own message", async () => {
  const dir = runCopy("scaffold-0x");
  appendFileSync(join(dir, "src/hello/index.tsx"), "\nconst broken: number = 'a';\n");
  const result = await cli(dir, ["validate"]);
  expect(result.exitCode).toBe(1);
  expect(result.output).toContain("Build failed, so there is nothing to validate.");
}, 120_000);

test("publish lints only the widget it publishes", async () => {
  const dir = runCopy("scaffold-0x");
  cpSync(join(dir, "src/hello"), join(dir, "src/other"), { recursive: true });
  appendFileSync(
    join(dir, "src/other/index.tsx"),
    "\nexport const stored = () => localStorage.length;\n",
  );
  const server = fixtureHub();
  const result = await cli(
    dir,
    [
      "publish",
      server.url,
      "--name",
      "hello",
      "--bump",
      "patch",
      "--scope",
      "glasshome",
      "--allow-prerelease-dash",
    ],
    server.url,
  );
  expect(server.requests).toHaveLength(1);
  expect(result.output).not.toContain("src/other");
}, 120_000);
