import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { isBunGlobalCache } from "./resolution";

export type TypecheckResult =
  | { status: "ok" }
  | { status: "failed"; output: string }
  | { status: "typescript_missing" }
  | { status: "tsconfig_missing" };

// Never bun's install cache, which resolves a bare name the project never installed.
export function resolveTypescript(cwd: string): string | null {
  try {
    const pkg = resolve(
      createRequire(join(cwd, "package.json")).resolve("typescript/package.json"),
    );
    return isBunGlobalCache(pkg) ? null : pkg;
  } catch {
    return null;
  }
}

interface RunOutput {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ProcessRunner = (cmd: string, args: string[], cwd: string) => RunOutput;

const spawnRunner: ProcessRunner = (cmd, args, cwd) => {
  const proc = Bun.spawnSync([cmd, ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
};

export function runTypecheck(
  cwd: string,
  run: ProcessRunner = spawnRunner,
  findTypescript: (cwd: string) => string | null = resolveTypescript,
): TypecheckResult {
  const pkg = findTypescript(cwd);
  const tsc = pkg === null ? null : join(dirname(pkg), "bin", "tsc");
  if (tsc === null || !existsSync(tsc)) return { status: "typescript_missing" };

  const tsconfig = join(cwd, "tsconfig.json");
  if (!existsSync(tsconfig)) return { status: "tsconfig_missing" };

  const proc = run(process.execPath, [tsc, "--noEmit", "-p", tsconfig], cwd);
  if (proc.code === 0) return { status: "ok" };

  const output = [proc.stdout, proc.stderr].join("").trim();
  return { status: "failed", output: output || `tsc exited ${proc.code}` };
}
