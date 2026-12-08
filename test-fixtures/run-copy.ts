import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const runs = join(import.meta.dir, ".runs");

export function runCopy(fixture: string): string {
  mkdirSync(runs, { recursive: true });
  const dir = mkdtempSync(join(runs, `${fixture}-`));
  cpSync(join(import.meta.dir, fixture), dir, { recursive: true });
  return dir;
}

export function removeRuns(): void {
  rmSync(runs, { recursive: true, force: true });
}
