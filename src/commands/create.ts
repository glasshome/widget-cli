import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { confirm } from "@clack/prompts";
import type { CommandResult } from "../cli/report";
import { findInstallRoot } from "../cli/project";
import { cancelled } from "../utils/prompt";
import { writeAgentStubs } from "../utils/agent-guide";
import { renderScaffold } from "../scaffold/render";
import { resolveWidgetFlags, type WidgetFlags } from "./add";

const SCOPE = /^[a-z0-9][a-z0-9-]*$/;

const NEXT_STEPS = [
  "bun widget dev",
  "bun widget publish --bump patch",
  "bun widget upgrade",
  "bunx @glasshome/widget-cli@1 create",
];

export interface CreateFlags extends WidgetFlags {
  scope?: string;
  yes?: boolean;
  dir?: string;
}

function isInsideGitRepo(from: string): boolean {
  const result = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], {
    cwd: from,
    stderr: "pipe",
  });
  return result.exitCode === 0;
}

async function agrees(question: string, yes: boolean, isTTY: boolean): Promise<boolean> {
  if (yes) return true;
  if (!isTTY) return false;
  const answer = await confirm({ message: question, initialValue: true });
  return !cancelled(answer) && answer;
}

const invalid = (message: string): CommandResult => ({
  refusal: { code: "invalid_request", message },
  items: [],
});

function scaffoldInto(
  targetDir: string,
  details: { name: string; description?: string },
  scope: string | undefined,
): CommandResult | undefined {
  try {
    const files = renderScaffold({
      name: details.name,
      description: details.description || `A GlassHome widget: ${details.name}`,
      scope,
    });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(targetDir, path)), { recursive: true });
      writeFileSync(join(targetDir, path), content);
    }
    writeAgentStubs(targetDir);
    return undefined;
  } catch (err) {
    rmSync(targetDir, { recursive: true, force: true });
    return invalid(
      `Could not scaffold ${targetDir}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function installDependencies(targetDir: string, yes: boolean, isTTY: boolean): Promise<void> {
  const install = findInstallRoot(targetDir);
  if (install.workspace) console.log(`Installing at ${install.root} (workspace root)`);
  if (await agrees("Install dependencies?", yes, isTTY)) {
    const proc = Bun.spawnSync(["bun", "install"], { cwd: install.root });
    if (proc.exitCode !== 0) console.log(`Install failed. Run bun install at ${install.root}.`);
  } else {
    console.log(`Run bun install at ${install.root}.`);
  }
}

async function initGit(cwd: string, targetDir: string, yes: boolean, isTTY: boolean) {
  if (isInsideGitRepo(cwd) || !(await agrees("Initialize git repository?", yes, isTTY))) return;
  if (Bun.spawnSync(["git", "init"], { cwd: targetDir }).exitCode === 0) {
    Bun.spawnSync(["git", "add", "-A"], { cwd: targetDir });
    Bun.spawnSync(["git", "commit", "-m", "Initial widget scaffold"], { cwd: targetDir });
  }
}

export async function runCreate(cwd: string, flags: CreateFlags = {}): Promise<CommandResult> {
  const isTTY = process.stdin.isTTY === true;
  if (flags.scope !== undefined && !SCOPE.test(flags.scope)) {
    return invalid("--scope must be lowercase letters, digits and hyphens.");
  }
  const details = await resolveWidgetFlags(flags, isTTY);
  if (!("name" in details)) return details;

  const targetDir = resolve(cwd, flags.dir ?? details.name);
  if (existsSync(targetDir)) return invalid(`${targetDir} already exists.`);

  const failed = scaffoldInto(targetDir, details, flags.scope);
  if (failed) return failed;
  console.log(`Created ${details.name} at ${targetDir}`);

  await installDependencies(targetDir, flags.yes === true, isTTY);
  await initGit(cwd, targetDir, flags.yes === true, isTTY);

  console.log("Next steps");
  for (const step of NEXT_STEPS) console.log(`  ${step}`);
  return { items: [] };
}
