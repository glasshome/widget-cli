import { log } from "@clack/prompts";
import color from "picocolors";
import type { CliRefusal } from "../cli/codes";
import type { Box, Theme } from "./board";
import { type ScalarConfig, parseScalarConfig } from "./scalar-config";
import { DEFAULT_DASH } from "./stage";
import { type CommandResult, printResult } from "../cli/report";
import { lintSource } from "../utils/lint-source";
import { withQuietStdout } from "../utils/quiet";

/**
 * Screenshot every widget's authored examples (light + dark) into
 * `<project>/preview/`, rendered on the sealed stage a dash serves, under the same
 * constraints as the hub's render worker: pinned date, DNS blackhole, per-render
 * timeout, hash pin.
 *
 * Playwright is an optional peer: check for it before importing anything that loads it.
 */
async function requirePlaywright(): Promise<CliRefusal | null> {
  try {
    await import("playwright");
    return null;
  } catch {
    return {
      code: "preview_deps_missing",
      message: "--png draws in Chromium through Playwright, which is not installed.",
      next: "Install them once: bun add -d playwright && bunx playwright install chromium",
    };
  }
}

const progress = (m: string) => {
  process.stdout.write(`${color.gray("│")}  ${color.dim(m)}\n`);
};

export async function runPreview(
  cwd: string,
  names: string[],
  isolate: boolean,
  dashUrl: string = DEFAULT_DASH,
): Promise<CommandResult> {
  const missing = await requirePlaywright();
  if (missing) return { refusal: missing, items: [] };
  const { capturePreviews } = await import("./capture");

  log.info(names.length ? `Previewing ${names.join(", ")}` : "Previewing all widgets");
  printResult({ items: lintSource(cwd, names.length ? names : undefined) });

  let summary: Awaited<ReturnType<typeof capturePreviews>>;
  try {
    summary = await withQuietStdout(() =>
      capturePreviews({ projectDir: cwd, dashUrl, only: names, isolate, onProgress: progress }),
    );
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }

  return reportSummary(summary);
}

type Summary = Awaited<ReturnType<typeof import("./capture").capturePreviews>>;

function listed(failures: Summary["failures"], line: (f: Summary["failures"][number]) => string) {
  return failures.map((f) => `  · ${line(f)}`).join("\n");
}

function reportFailures(failures: Record<"hangs" | "integrity" | "crashes", Summary["failures"]>) {
  if (failures.crashes.length) {
    log.error(
      `Widget crashed (no image written):\n${listed(failures.crashes, (f) => `${f.widget}  ${f.detail}`)}`,
    );
  }
  // Real miss: a render still too slow after one retry. Its slot is left without
  // a PNG; everything else rendered.
  if (failures.hangs.length) {
    log.warn(
      `Too slow to render, even after a retry (no image written):\n${listed(failures.hangs, (f) => `${f.widget}  ${f.detail}`)}`,
    );
  }
  // Should never happen: a bundle's bytes changed mid-run. This is a real
  // problem, not a slow render.
  if (failures.integrity.length) {
    log.error(
      `A bundle changed while rendering (report this):\n${listed(failures.integrity, (f) => f.widget)}`,
    );
  }
}

function reportSummary(summary: Summary): CommandResult {
  const hangs = summary.failures.filter((f) => f.kind === "hang");
  const integrity = summary.failures.filter((f) => f.kind === "integrity");
  const crashes = summary.failures.filter((f) => f.kind === "crash");
  const networkWidgets = [
    ...new Set(summary.failures.filter((f) => f.kind === "network").map((f) => f.widget)),
  ];
  const attempted = summary.shots + hangs.length + crashes.length;
  const broken = hangs.length > 0 || integrity.length > 0 || crashes.length > 0;

  // Headline: plain count of what landed in preview/. A miss only matters if a
  // render could not complete (hangs) or a bundle changed under us (integrity).
  const out = color.cyan("preview/");
  if (broken) log.warn(`Rendered ${summary.shots} of ${attempted} previews into ${out}`);
  else log.success(`Rendered ${summary.shots} previews (light + dark) into ${out}`);

  if (summary.skipped.length) {
    log.message(color.dim(`No examples to render: ${summary.skipped.join(", ")}`));
  }
  reportFailures({ hangs, integrity, crashes });

  // Informational, not a failure: some widgets have no offline data and reach
  // for the network. The request is blocked and nothing leaves the machine; the
  // widget renders a placeholder. Expected for camera; worth a glance if another
  // widget shows up here.
  if (networkWidgets.length) {
    log.message(
      color.dim(
        `Used a placeholder (no offline data; network blocked, nothing left the machine): ${networkWidgets.join(", ")}`,
      ),
    );
  }

  return broken ? failed("Some previews did not render.") : { items: [] };
}

export interface SweepFlags {
  sizes?: string | boolean;
  theme?: string;
  example?: string;
  at?: string;
  config?: string;
  service?: string[];
  click?: string;
  sheet?: string;
  eval?: string;
}

export function wantsSweep(flags: SweepFlags): boolean {
  return Object.values(flags).some((v) => v !== undefined && !(Array.isArray(v) && v.length === 0));
}

export type DevFlags = SweepFlags & { png?: boolean; isolate?: boolean };

const BROWSER_FLAGS = ["click", "eval", "isolate"] as const;
const SWEEP_ONLY_FLAGS = ["sizes", "at", "config", "service", "click", "eval", "sheet"] as const;

export function devMode(
  flags: DevFlags,
): { ok: true; mode: "board" | "single" | "sweep" } | { ok: false; refusal: CliRefusal } {
  if (!flags.png) {
    const named = BROWSER_FLAGS.find((name) => {
      const value = flags[name];
      return value !== undefined && value !== false;
    });
    if (named) {
      return {
        ok: false,
        refusal: {
          code: "needs_png",
          message: `--${named} drives a browser, so it runs with --png.`,
          next: "Run the same command with --png",
        },
      };
    }
    return { ok: true, mode: "board" };
  }
  const sweeps = wantsSweep(Object.fromEntries(SWEEP_ONLY_FLAGS.map((n) => [n, flags[n]])));
  if (sweeps && flags.isolate) {
    return {
      ok: false,
      refusal: {
        code: "sweep_isolate",
        message: "--isolate gives each widget its own browser, which a sweep does not do.",
        next: "Drop --isolate, or drop the sweep flags",
      },
    };
  }
  return { ok: true, mode: sweeps ? "sweep" : "single" };
}

const failed = (message: string): CommandResult => ({
  refusal: { code: "preview_failed", message },
  items: [],
});

function fail(message: string): never {
  throw new Error(message);
}

export function parseSizes(value: string | boolean | undefined, grid: Box[]): Box[] {
  if (value === undefined) return [];
  if (value === "grid") return grid;
  return String(value)
    .split(",")
    .map((s) => {
      const m = s.trim().match(/^(\d+)x(\d+)$/);
      if (!m)
        fail(
          `--sizes takes grid, or WIDTHxHEIGHT pairs in pixels like 150x156,340x242 (got "${s}")`,
        );
      return { width: Number(m[1]), height: Number(m[2]) };
    });
}

export function parseThemes(value: string | undefined): Theme[] {
  if (!value) return ["light", "dark"];
  const themes = value.split(",");
  for (const t of themes)
    if (t !== "light" && t !== "dark") fail(`--theme is light, dark or both (got "${t}")`);
  return themes as Theme[];
}

export function parseConfig(value: string | undefined): ScalarConfig | undefined {
  if (!value) return undefined;
  try {
    return parseScalarConfig(value);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

/**
 * Render widgets at chosen pixel sizes, with the config, demo state or clock
 * overridden, into `<project>/preview/sweep/`, plus a contact sheet per example
 * and theme when several sizes are rendered.
 */
export async function runSweepPreview(
  cwd: string,
  names: string[],
  flags: SweepFlags,
  dashUrl: string = DEFAULT_DASH,
): Promise<CommandResult> {
  const missing = await requirePlaywright();
  if (missing) return { refusal: missing, items: [] };
  try {
    return await sweepPreview(cwd, names, flags, dashUrl);
  } catch (err) {
    return failed(err instanceof Error ? err.message : String(err));
  }
}

async function sweepPreview(
  cwd: string,
  names: string[],
  flags: SweepFlags,
  dashUrl: string,
): Promise<CommandResult> {
  const { DEFAULT_SIZES, runSweep } = await import("./sweep");
  const at = flags.at ? new Date(flags.at) : undefined;
  if (at && Number.isNaN(at.getTime()))
    fail(`--at takes an ISO time like 2026-06-15T21:00:00 (got "${flags.at}")`);
  const examples = flags.example ? flags.example.split(",").map(Number) : [];
  if (examples.some((n) => !Number.isInteger(n) || n < 0))
    fail("--example takes example numbers, starting at 0");

  printResult({ items: lintSource(cwd, names.length ? names : undefined) });
  const summary = await withQuietStdout(() =>
    runSweep({
      projectDir: cwd,
      dashUrl,
      only: names,
      themes: parseThemes(flags.theme),
      examples,
      sizes: parseSizes(flags.sizes, DEFAULT_SIZES),
      at,
      config: parseConfig(flags.config),
      services: flags.service ?? [],
      click: flags.click,
      sheet: flags.sheet,
      evaluate: flags.eval,
      onProgress: progress,
      onResult: (line) => process.stdout.write(`${line}\n`),
    }),
  );

  const sheets = summary.sheets ? ` and ${summary.sheets} contact sheet(s)` : "";
  log.success(`Rendered ${summary.shots} image(s)${sheets} into ${color.cyan("preview/sweep/")}`);
  if (summary.failures.length) log.warn(summary.failures.map((f) => `  · ${f}`).join("\n"));
  return summary.failures.length ? failed("Some images did not render.") : { items: [] };
}
