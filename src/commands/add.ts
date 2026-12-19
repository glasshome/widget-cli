import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { text } from "@clack/prompts";
import { requireFlag } from "../cli/flags";
import type { CommandResult } from "../cli/report";
import { cancelled } from "../utils/prompt";
import { renderScaffold } from "../scaffold/render";

const WIDGET_NAME = /^[a-z][a-z0-9-]*$/;

export interface WidgetFlags {
  name?: string;
  description?: string;
}

export function addWidgetFiles(name: string, description?: string): Record<string, string> {
  const files = renderScaffold({
    name,
    description: description || `A GlassHome widget: ${name}`,
  });
  return Object.fromEntries(
    Object.entries(files).filter(([path]) => path.startsWith(`src/${name}/`)),
  );
}

function invalidName(value: string | undefined): string | undefined {
  if (!value) return "Name is required";
  if (/\s/.test(value)) return "Name cannot contain spaces";
  if (!/^[a-z]/.test(value)) return "Name must start with a lowercase letter";
  if (!WIDGET_NAME.test(value)) return "Name must be lowercase alphanumeric with optional hyphens";
}

async function askName(): Promise<string | null> {
  const name = await text({ message: "Widget name", placeholder: "clock", validate: invalidName });
  return cancelled(name) ? null : String(name);
}

async function askDescription(): Promise<string | null> {
  const description = await text({
    message: "Description",
    placeholder: "A GlassHome dashboard widget",
    defaultValue: "",
  });
  return cancelled(description) ? null : String(description);
}

export async function resolveWidgetFlags(
  flags: WidgetFlags,
  isTTY: boolean,
): Promise<{ name: string; description: string } | CommandResult> {
  const missing =
    requireFlag("--name", flags.name, isTTY) ??
    requireFlag("--description", flags.description, isTTY);
  if (missing) return { refusal: missing, items: [] };
  const name = flags.name ?? (await askName());
  if (name === null) return { refusal: cancelledRefusal(), items: [] };
  const problem = invalidName(name);
  if (problem) {
    return {
      refusal: { code: "invalid_request", message: `--name: ${problem}.` },
      items: [],
    };
  }
  const description = flags.description ?? (await askDescription());
  if (description === null) return { refusal: cancelledRefusal(), items: [] };
  return { name, description };
}

function cancelledRefusal() {
  return { code: "invalid_request" as const, message: "Cancelled." };
}

export async function runAdd(cwd: string, flags: WidgetFlags = {}): Promise<CommandResult> {
  const details = await resolveWidgetFlags(flags, process.stdin.isTTY === true);
  if (!("name" in details)) return details;

  const files = addWidgetFiles(details.name, details.description);
  const widgetDir = resolve(cwd, "src", details.name);
  if (existsSync(widgetDir)) {
    return {
      refusal: {
        code: "invalid_request",
        message: `src/${details.name}/ already exists.`,
      },
      items: [],
    };
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    writeFileSync(resolve(cwd, path), content);
  }
  console.log(`Widget "${details.name}" added at src/${details.name}/`);
  console.log("Run `bun widget build` to build it.");
  return { items: [] };
}
