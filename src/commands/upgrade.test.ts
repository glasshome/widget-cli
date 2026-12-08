import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exitCode } from "../cli/report";
import { runUpgrade, sdkDependencySection } from "./upgrade";

const tmpDir = mkdtempSync(join(tmpdir(), "glasshome-upgrade-"));

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("runUpgrade", () => {
  test("leaves every manifest sdkVersion as publish wrote it", async () => {
    writeFileSync(join(tmpDir, "package.json"), JSON.stringify({ workspaces: ["widgets"] }));
    mkdirSync(join(tmpDir, "widget-sdk"), { recursive: true });
    writeFileSync(join(tmpDir, "widget-sdk", "package.json"), JSON.stringify({ version: "1.9.0" }));
    const project = join(tmpDir, "widgets");
    mkdirSync(join(project, "src", "demo"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ peerDependencies: { "@glasshome/widget-sdk": "^1.9.0" } }),
    );
    writeFileSync(join(project, "src", "demo", "index.tsx"), "export default {};\n");
    const manifestPath = join(project, "src", "demo", "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ name: "Demo", sdkVersion: "^1.5.0" }));

    await runUpgrade(project);

    expect(JSON.parse(readFileSync(manifestPath, "utf-8")).sdkVersion).toBe("^1.5.0");
  });

  test("a build that fails after the upgrade exits 1", async () => {
    const root = join(tmpDir, "failing");
    mkdirSync(join(root, "widget-sdk"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["widgets"] }));
    writeFileSync(join(root, "widget-sdk", "package.json"), JSON.stringify({ version: "1.9.0" }));
    const project = join(root, "widgets");
    mkdirSync(join(project, "src", "demo"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ peerDependencies: { "@glasshome/widget-sdk": "^1.5.0" } }),
    );
    writeFileSync(join(project, "src", "demo", "index.tsx"), "export default {};\n");

    const result = await runUpgrade(project);

    expect(result.refusal?.code).toBe("build_failed");
    expect(exitCode(result)).toBe(1);
  });

  test("moves a manifest floored at another major onto the workspace SDK's major", async () => {
    const root = join(tmpDir, "major");
    mkdirSync(join(root, "widget-sdk"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["widgets"] }));
    writeFileSync(
      join(root, "widget-sdk", "package.json"),
      JSON.stringify({ version: "1.34.1", glasshome: { sdkMajor: 2 } }),
    );
    const project = join(root, "widgets");
    mkdirSync(join(project, "src", "demo"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ peerDependencies: { "@glasshome/widget-sdk": "^1.9.0" } }),
    );
    writeFileSync(join(project, "src", "demo", "index.tsx"), "export default {};\n");
    const manifestPath = join(project, "src", "demo", "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ name: "Demo", sdkVersion: "^1.5.0" }));

    await runUpgrade(project);

    expect(JSON.parse(readFileSync(manifestPath, "utf-8")).sdkVersion).toBe("^2.0.0");
  });
});

describe("runUpgrade on an SDK 1 project with a shared folder", () => {
  test("a shared folder with index.tsx and no manifest.json is left alone", async () => {
    const root = join(tmpDir, "shared");
    mkdirSync(join(root, "widget-sdk"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({ workspaces: ["widgets"] }));
    writeFileSync(
      join(root, "widget-sdk", "package.json"),
      JSON.stringify({ version: "1.34.1", glasshome: { sdkMajor: 2 } }),
    );
    const project = join(root, "widgets");
    mkdirSync(join(project, "src", "demo"), { recursive: true });
    mkdirSync(join(project, "src", "shared"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ peerDependencies: { "@glasshome/widget-sdk": "^1.9.0" } }),
    );
    writeFileSync(join(project, "src", "demo", "index.tsx"), "export default {};\n");
    writeFileSync(join(project, "src", "shared", "index.tsx"), "export {};\n");
    const manifestPath = join(project, "src", "demo", "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ name: "Demo", sdkVersion: "^1.5.0" }));

    await runUpgrade(project);

    expect(JSON.parse(readFileSync(manifestPath, "utf-8")).sdkVersion).toBe("^2.0.0");
  });
});

describe("sdkDependencySection", () => {
  test("finds the SDK in whichever section declares it", () => {
    expect(sdkDependencySection({ peerDependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
      "peerDependencies",
    );
    expect(sdkDependencySection({ devDependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
      "devDependencies",
    );
    expect(sdkDependencySection({ dependencies: { "@glasshome/widget-sdk": "^1.10.2" } })).toBe(
      "dependencies",
    );
  });

  test("returns null when the SDK is not declared", () => {
    expect(sdkDependencySection({ dependencies: { zod: "^4" } })).toBeNull();
  });
});

describe("upgrade on a standalone SDK 1 project", () => {
  const dir = mkdtempSync(join(tmpdir(), "glasshome-upgrade-sdk1-"));
  const project = join(dir, "project");
  const versions = ["1.36.2", "2.0.0"];
  const tarballs = new Map(
    versions.map((version) => {
      const at = join(dir, `sdk-${version}`);
      mkdirSync(join(at, "package"), { recursive: true });
      writeFileSync(
        join(at, "package", "package.json"),
        JSON.stringify({ name: "@glasshome/widget-sdk", version }),
      );
      Bun.spawnSync(["tar", "czf", "sdk.tgz", "package"], { cwd: at });
      return [`/sdk-${version}.tgz`, readFileSync(join(at, "sdk.tgz"))];
    }),
  );

  const registry = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const tarball = tarballs.get(url.pathname);
      if (tarball) return new Response(tarball);
      if (decodeURIComponent(url.pathname) !== "/@glasshome/widget-sdk") {
        return new Response("{}", { status: 404 });
      }
      const entry = (version: string) => ({
        name: "@glasshome/widget-sdk",
        version,
        dist: { tarball: `${url.origin}/sdk-${version}.tgz` },
      });
      return Response.json({
        name: "@glasshome/widget-sdk",
        "dist-tags": { latest: "1.36.2" },
        versions: Object.fromEntries(versions.map((version) => [version, entry(version)])),
      });
    },
  });

  afterAll(async () => {
    await registry.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a bare upgrade moves it to SDK 2 and never answers with the upgrade refusal", async () => {
    mkdirSync(join(project, "node_modules/@glasshome/widget-sdk"), { recursive: true });
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({ name: "p", devDependencies: { "@glasshome/widget-sdk": "1.36.1" } }),
    );
    writeFileSync(
      join(project, "node_modules/@glasshome/widget-sdk/package.json"),
      JSON.stringify({ name: "@glasshome/widget-sdk", version: "1.36.1" }),
    );

    const run = Bun.spawn(["bun", join(import.meta.dir, "../../bin/cli.ts"), "upgrade"], {
      cwd: project,
      env: {
        ...process.env,
        HOME: dir,
        CI: "1",
        BUN_CONFIG_REGISTRY: registry.url.origin,
        BUN_INSTALL_CACHE_DIR: join(dir, "cache"),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    await run.exited;
    const output = `${stdout}${stderr}`;

    const installed = join(project, "node_modules/@glasshome/widget-sdk/package.json");
    expect(JSON.parse(readFileSync(installed, "utf-8")).version).toBe("2.0.0");
    expect(output).not.toContain("sdk_major_unsupported");
  });
});
