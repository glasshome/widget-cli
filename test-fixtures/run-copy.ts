import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

export function setPackageName(dir: string, name: string): void {
  const path = join(dir, "package.json");
  const json = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...json, name }));
}

export function copyWidget(dir: string, from: string, to: string): void {
  cpSync(join(dir, "src", from), join(dir, "src", to), { recursive: true });
}

const BIN = join(FIXTURES, "../bin/cli.ts");

export function cli(dir: string, argv: string[]) {
  return Bun.spawnSync(["bun", BIN, ...argv], {
    cwd: dir,
    env: { ...process.env, HOME: join(tmpdir(), "glasshome-cli-home"), CI: "1" },
    stdin: "ignore",
  });
}

export function addMessagesKey(
  dir: string,
  widget: string,
  messages: Record<string, string>,
): void {
  const path = join(dir, "src", widget, "index.tsx");
  const source = readFileSync(path, "utf8");
  writeFileSync(
    path,
    source.replace("defineWidget({", `defineWidget({ messages: ${JSON.stringify(messages)},`),
  );
}
