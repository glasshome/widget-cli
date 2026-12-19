import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepRuns } from "./run-copy";

describe("fixture copies", () => {
  test("a run keeps the copies of running tests and removes those of exited ones", () => {
    const runs = mkdtempSync(join(tmpdir(), "runs-"));
    try {
      const exited = Bun.spawnSync(["true"]).pid;
      for (const entry of [String(process.pid), String(exited), "one-widget-1a2b3c4d"]) {
        mkdirSync(join(runs, entry, "src"), { recursive: true });
      }
      sweepRuns(runs);
      expect(readdirSync(runs)).toEqual([String(process.pid)]);
    } finally {
      rmSync(runs, { recursive: true, force: true });
    }
  });
});
