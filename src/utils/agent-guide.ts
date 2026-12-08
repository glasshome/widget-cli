import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { UPGRADE_LINE } from "../cli/names";

const GUIDE_PATH = "node_modules/@glasshome/widget-sdk/guide/widgets.md";
const START = "<!-- glasshome-widget:start -->";
const END = "<!-- glasshome-widget:end -->";
const SKILL_FILE = ".claude/skills/glasshome-widget/SKILL.md";

const SOLID_PRIMER = "node_modules/solid-js/skills/solid-2.0/SKILL.md";

const pointer = `Read \`${GUIDE_PATH}\` (or an ancestor's \`node_modules\`) before working on a widget. It matches the installed SDK; \`bun widget upgrade\` updates both.
On SDK 1? Run \`${UPGRADE_LINE}\`, fix each \`fix\` line, run it again until it lists nothing.
Solid 2 changed from Solid 1; read \`${SOLID_PRIMER}\` before writing reactive code.`;

const skill = `---
name: glasshome-widget
description: Use when building, styling, previewing or reviewing a GlassHome widget in this project.
---

# GlassHome widgets

${pointer}

${START}
Managed by \`bun widget upgrade\`. Delete this block to own the file.
${END}
`;

const agentsBlock = `${START}
## GlassHome widgets

${pointer}
${END}`;

export type StubResult = "written" | "updated" | "kept";

export type StubPlan = Record<
  "skill" | "agents",
  { path: string; text: string; result: StubResult }
>;

/** The skill is ours while it still carries the marker; without it the author owns the file. */
function planSkill(current: string | null): { text: string; result: StubResult } {
  if (current === null) return { text: skill, result: "written" };
  if (!current.includes(START) || current === skill) return { text: current, result: "kept" };
  return { text: skill, result: "updated" };
}

function planAgents(current: string | null): { text: string; result: StubResult } {
  if (current === null) return { text: `${agentsBlock}\n`, result: "written" };
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start !== -1 && end < start) return { text: current, result: "kept" };
  const next =
    start !== -1
      ? current.slice(0, start) + agentsBlock + current.slice(end + END.length)
      : `${current.trimEnd()}\n\n${agentsBlock}\n`;
  return { text: next, result: next === current ? "kept" : "updated" };
}

export function planAgentStubs(read: (path: string) => string | null): StubPlan {
  return {
    skill: { path: SKILL_FILE, ...planSkill(read(SKILL_FILE)) },
    agents: { path: "AGENTS.md", ...planAgents(read("AGENTS.md")) },
  };
}

/** Point coding agents (Claude skill, AGENTS.md) at the guide the installed SDK ships. */
export function writeAgentStubs(projectDir: string): { skill: StubResult; agents: StubResult } {
  const plan = planAgentStubs((path) => {
    const abs = join(projectDir, path);
    return existsSync(abs) ? readFileSync(abs, "utf-8") : null;
  });
  for (const { path, text, result } of Object.values(plan)) {
    if (result === "kept") continue;
    mkdirSync(dirname(join(projectDir, path)), { recursive: true });
    writeFileSync(join(projectDir, path), text);
  }
  return { skill: plan.skill.result, agents: plan.agents.result };
}
