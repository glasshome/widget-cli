import { cpSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";

const FIXTURES = import.meta.dir;
const SUFFIX = ".fixture";

function stripSuffix(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) stripSuffix(path);
    else if (entry.name.endsWith(SUFFIX)) renameSync(path, path.slice(0, -SUFFIX.length));
  }
}

export function runCopy(name: string): string {
  const runs = join(FIXTURES, ".runs");
  mkdirSync(runs, { recursive: true });
  const dir = join(runs, `${name}-${crypto.randomUUID().slice(0, 8)}`);
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  stripSuffix(dir);
  return dir;
}
