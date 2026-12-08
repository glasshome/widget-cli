import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { cancel, log, text } from "@clack/prompts";
import { cancelled } from "../utils/prompt";
import { renderScaffold } from "../scaffold/render";

/** Create the widget source files in src/{widgetName}/. */
function scaffoldWidget(
  cwd: string,
  opts: {
    widgetName: string;
    description: string;
  },
): void {
  const { widgetName, description } = opts;
  const widgetDir = resolve(cwd, "src", widgetName);

  if (existsSync(widgetDir)) {
    throw new Error(`src/${widgetName}/ already exists`);
  }

  const files = renderScaffold({
    name: widgetName,
    description: description || `A GlassHome dashboard widget: ${widgetName}`,
  });
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith(`src/${widgetName}/`)) continue;
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    writeFileSync(resolve(cwd, path), content);
  }
}

/** Interactive prompts for widget details. Returns null if cancelled. */
export async function promptWidgetDetails(defaults?: { widgetName?: string }): Promise<{
  widgetName: string;
  description: string;
} | null> {
  const widgetName = await text({
    message: "Widget name",
    placeholder: "clock",
    defaultValue: defaults?.widgetName,
    validate(value) {
      if (!value) return "Name is required";
      if (/\s/.test(value)) return "Name cannot contain spaces";
      if (!/^[a-z]/.test(value)) return "Name must start with a lowercase letter";
      if (!/^[a-z][a-z0-9-]*$/.test(value))
        return "Name must be lowercase alphanumeric with optional hyphens";
    },
  });
  if (cancelled(widgetName)) {
    cancel("Operation cancelled.");
    return null;
  }

  const description = await text({
    message: "Description (optional)",
    placeholder: "A GlassHome dashboard widget",
    defaultValue: "",
  });
  if (cancelled(description)) {
    cancel("Operation cancelled.");
    return null;
  }

  return {
    widgetName,
    description,
  };
}

export async function runAdd(
  cwd: string,
  flags: { name?: string; description?: string } = {},
): Promise<void> {
  // Verify project structure
  const srcDir = resolve(cwd, "src");
  if (!existsSync(srcDir)) {
    log.error("No src/ directory found. Are you in a GlassHome widget project?");
    process.exit(1);
  }

  const details = flags.name
    ? { widgetName: flags.name, description: flags.description ?? "" }
    : await promptWidgetDetails();
  if (!details) process.exit(0);
  if (!/^[a-z][a-z0-9-]*$/.test(details.widgetName)) {
    log.error("--name must be lowercase letters, digits and hyphens, starting with a letter.");
    process.exit(1);
  }

  const widgetDir = resolve(srcDir, details.widgetName);
  if (existsSync(widgetDir)) {
    log.error(`src/${details.widgetName}/ already exists.`);
    process.exit(1);
  }

  try {
    scaffoldWidget(cwd, details);
    log.success(`Widget "${details.widgetName}" added at src/${details.widgetName}/`);
    log.info("Run `bun widget build` to build it.");
  } catch (err) {
    log.error(`Failed to add widget: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
