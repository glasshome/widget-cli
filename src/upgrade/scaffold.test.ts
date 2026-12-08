import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { runBuild } from "../build/run-build";
import type { ReportItem } from "../cli/report";
import { renderScaffold, SCAFFOLD_PINS } from "../scaffold/render";
import { gitCopy } from "../../test-fixtures/run-copy";
import { runUpgrade, type UpgradeDeps } from "./run";

const PINS = { solid: "2.0.3", web: "2.0.3", typescript: "7.0.2" };
const TO = "2.0.0";
const DEPS: UpgradeDeps = {
  install: async () => ({ ok: true, stderr: "" }),
  build: runBuild,
  sdkPackage: async () => PINS,
};

function commit(dir: string, message: string): void {
  Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qam",
      message,
    ],
    { cwd: dir },
  );
}

const typeErrors = (items: readonly ReportItem[]): string[] =>
  items
    .filter((item) => item.rule === "CHECK-types")
    .map((item) => `${item.file}:${item.line} ${item.message.split(":")[0]}`);

const OPEN_GAPS = [
  "src/hello/index.tsx:7 TS2305",
  "src/hello/index.tsx:9 TS2305",
  "src/hello/index.tsx:13 TS2339",
  "src/hello/index.tsx:31 TS2322",
  "src/hello/index.tsx:43 TS2339",
  "src/hello/index.tsx:44 TS2339",
  "src/hello/index.tsx:47 TS2339",
  "src/hello/index.tsx:81 TS2322",
];

for (const name of ["scaffold-0x", "scaffold-0.15"]) {
  test(`${name} upgrades to the SDK 2 scaffold and stays there`, async () => {
    const dir = gitCopy(name);
    const { description } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const first = await runUpgrade(dir, { to: TO }, DEPS);
    expect(typeErrors(first.items)).toEqual(OPEN_GAPS);
    expect(first.build).toEqual({ ok: false, errors: OPEN_GAPS.length, widgets: 1 });
    const want = renderScaffold({ name: "hello", description });
    const sdkPin = `"@glasshome/widget-sdk": "${SCAFFOLD_PINS["@glasshome/widget-sdk"]}"`;
    want["package.json"] = (want["package.json"] ?? "").replace(
      sdkPin,
      `"@glasshome/widget-sdk": "${TO}"`,
    );
    for (const file of ["package.json", "tsconfig.json"]) {
      expect(readFileSync(join(dir, file), "utf8")).toBe(want[file] ?? "");
    }
    for (const gone of [".mise.toml", "vite.config.ts", "src/hello/manifest.json"]) {
      expect(existsSync(join(dir, gone))).toBe(false);
    }
    commit(dir, "upgrade");
    const second = await runUpgrade(dir, { to: TO }, DEPS);
    expect(second.summary.done).toBe(0);
    expect(second.items).toEqual(first.items.filter((item) => item.status === "fix"));
  });
}
