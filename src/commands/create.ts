import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cancel, confirm, log, note, spinner, text } from "@clack/prompts";
import color from "picocolors";
import { writeAgentStubs } from "../utils/agent-guide";
import { cancelled } from "../utils/prompt";
import { renderScaffold } from "../scaffold/render";
import { promptWidgetDetails } from "./add";

/** Walk up from cwd looking for a package.json with a `workspaces` field. */
function findMonorepoRoot(from: string): string | null {
  let dir = resolve(from);
  const root = (dir.match(/^[A-Za-z]:\\/) ?? ["/"])[0];
  while (true) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
        if (pkg.workspaces) return dir;
      } catch {}
    }
    const parent = dirname(dir);
    if (parent === dir || parent === root) break;
    dir = parent;
  }
  return null;
}

/** Check if cwd is inside an existing git repository. */
function isInsideGitRepo(from: string): boolean {
  const result = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], {
    cwd: from,
    stderr: "pipe",
  });
  return result.exitCode === 0;
}

export async function runCreate() {
  const projectName = await text({
    message: "Project name",
    placeholder: "my-widgets",
    defaultValue: "my-widgets",
    validate(value) {
      if (!value) return "Name is required";
      if (/\s/.test(value)) return "Name cannot contain spaces";
      if (!/^[a-z]/.test(value)) return "Name must start with a lowercase letter";
      if (!/^[a-z][a-z0-9-]*$/.test(value))
        return "Name must be lowercase alphanumeric with optional hyphens";
    },
  });

  if (cancelled(projectName)) {
    cancel("Operation cancelled.");
    process.exit(0);
  }

  const projectDescription = await text({
    message: "Project description (optional)",
    placeholder: "My GlassHome widget collection",
    defaultValue: "",
  });

  if (cancelled(projectDescription)) {
    cancel("Operation cancelled.");
    process.exit(0);
  }

  log.info("Let's set up your first widget:");

  const widgetDetails = await promptWidgetDetails();
  if (!widgetDetails) process.exit(0);

  const targetDir = resolve(process.cwd(), projectName);

  if (existsSync(targetDir)) {
    cancel(`Directory "${projectName}" already exists.`);
    process.exit(1);
  }

  const s = spinner();
  s.start("Scaffolding widget project...");

  try {
    const files = renderScaffold({
      name: widgetDetails.widgetName,
      description:
        widgetDetails.description ||
        projectDescription ||
        `A GlassHome widget: ${widgetDetails.widgetName}`,
      project: projectName,
    });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(targetDir, path)), { recursive: true });
      writeFileSync(join(targetDir, path), content);
    }
    writeAgentStubs(targetDir);

    s.stop("Widget project created!");

    // Post-scaffold: auto-install
    const monorepoRoot = findMonorepoRoot(process.cwd());
    const installCwd = monorepoRoot ?? targetDir;
    const installHint = monorepoRoot ? " (from monorepo root)" : "";

    const shouldInstall = await confirm({
      message: `Install dependencies?${installHint}`,
      initialValue: true,
    });

    if (!cancelled(shouldInstall) && shouldInstall) {
      const installSpinner = spinner();
      installSpinner.start("Installing dependencies...");
      const installProc = Bun.spawnSync(["bun", "install"], { cwd: installCwd });
      if (installProc.exitCode === 0) {
        installSpinner.stop("Dependencies installed");
      } else {
        installSpinner.stop(
          monorepoRoot
            ? "Install failed, run `bun install` from the monorepo root"
            : "Install failed, you can run `bun install` manually",
        );
      }
    }

    // Post-scaffold: git init (skip when already inside a git repo)
    const inGitRepo = isInsideGitRepo(process.cwd());

    if (inGitRepo) {
      log.info("Skipping git init, already in a git repository");
    } else {
      const shouldGit = await confirm({
        message: "Initialize git repository?",
        initialValue: true,
      });

      if (!cancelled(shouldGit) && shouldGit) {
        const gitSpinner = spinner();
        gitSpinner.start("Initializing git repository...");
        const initProc = Bun.spawnSync(["git", "init"], { cwd: targetDir });
        if (initProc.exitCode === 0) {
          Bun.spawnSync(["git", "add", "-A"], { cwd: targetDir });
          Bun.spawnSync(["git", "commit", "-m", "Initial widget scaffold"], { cwd: targetDir });
          gitSpinner.stop("Git repository initialized");
        } else {
          gitSpinner.stop("Git init failed, you can run `git init` manually");
        }
      }
    }

    // Next-steps guide
    const cmd = (c: string, desc: string) => `${color.cyan(c.padEnd(30))} ${color.dim(desc)}`;
    const steps: string[] = [];
    if (monorepoRoot) {
      steps.push(cmd("bun install", "from monorepo root, links workspace packages"));
      steps.push(color.cyan(`cd ${projectName}`));
    } else {
      steps.push(color.cyan(`cd ${projectName}`));
      if (cancelled(shouldInstall) || !shouldInstall) steps.push(color.cyan("bun install"));
    }
    steps.push(cmd("bun widget dev --dash <url>", "rebuild on save and upload to a dashboard"));
    steps.push(cmd("bun widget add", "add another widget"));
    steps.push(cmd("bun widget build", "build all widgets"));
    steps.push(cmd("bun widget validate", "validate all widgets"));
    steps.push(cmd("bun widget publish", "build & publish to GlassHome Hub"));
    steps.push(cmd("bun widget info", "show widget metadata"));
    steps.push(cmd("bun widget upgrade", "upgrade @glasshome/widget-sdk"));
    note(steps.join("\n"), "Next steps");
  } catch (err) {
    s.stop("Failed to scaffold widget project.");
    rmSync(targetDir, { recursive: true, force: true });
    cancel(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
