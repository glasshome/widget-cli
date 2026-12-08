import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const runs = join(import.meta.dir, ".runs");
const made: string[] = [];

export function runCopy(fixture: string): string {
  mkdirSync(runs, { recursive: true });
  const dir = mkdtempSync(join(runs, `${fixture}-`));
  cpSync(join(import.meta.dir, fixture), dir, { recursive: true });
  made.push(dir);
  return dir;
}

// Several runs of one suite share .runs, so each removes only the copies it made.
export function removeRuns(): void {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}
