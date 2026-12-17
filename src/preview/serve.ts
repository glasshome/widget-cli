import { resolve } from "node:path";
import { type BuiltWidget, runBuild } from "../build/run-build";
import { distPaths } from "../utils/manifest";
import { existsSync } from "node:fs";
import { formatItem, formatRefusal } from "../cli/report";
import { filesBase, startStageServer } from "./stage-server";
import {
  assertExampleSetup,
  assertWidgetSdk,
  fetchStage,
  readStage,
  stageCacheRoot,
} from "./stage";

export interface HarnessServer {
  base: string;
  origin: string;
  /** The board page, which draws every widget and redraws it after `rebuilt`. */
  board: string;
  distDir: string;
  widgets: string[];
  sdkVersion: string;
  withCss: ReadonlySet<string>;
  rebuilt: (names: string[], findings?: string[]) => void;
  withFiles: ReadonlySet<string>;
  close: () => Promise<void>;
}

export interface StageRequest {
  widget: string;
  ex: number;
  theme: "light" | "dark";
  box?: { width: number; height: number };
  config?: Record<string, string | number | boolean>;
  services?: string[];
  at?: Date;
  sheet?: string;
}

export function stageUrl(
  server: Pick<HarnessServer, "base" | "withCss" | "withFiles">,
  req: StageRequest,
): string {
  const q = new URLSearchParams({
    src: `/dist/${req.widget}/index.js`,
    man: `/manifest/${req.widget}.json`,
  });
  if (server.withCss.has(req.widget)) q.set("css", `/dist/${req.widget}/index.css`);
  if (server.withFiles.has(req.widget)) q.set("files", filesBase(req.widget));
  q.set("ex", String(req.ex));
  q.set("theme", req.theme);
  if (req.box) {
    q.set("pw", String(req.box.width));
    q.set("ph", String(req.box.height));
  }
  if (req.config) q.set("cfg", Buffer.from(JSON.stringify(req.config)).toString("base64url"));
  for (const s of req.services ?? []) q.append("svc", s);
  if (req.at) q.set("at", req.at.toISOString());
  if (req.sheet) q.set("sheet", req.sheet);
  return `${server.base}?${q}`;
}

/**
 * Build the widget bundles, fetch the dash's stage, and serve both on loopback.
 * The stage page can reach only what is listed here: its verified files, the
 * built bundles, files and manifests, and the two icon sets.
 */
export async function serveHarness(
  projectDir: string,
  only: string[],
  dashUrl: string,
  progress: (message: string) => void,
  note: (line: string) => void,
): Promise<HarnessServer> {
  progress(only.length ? `Building ${only.join(", ")}...` : "Building widgets...");
  const built = await runBuild(projectDir, only.length ? { only } : {});
  if (built.refusal) throw new Error(formatRefusal(built.refusal));
  const errors = built.items.filter((item) => item.status === "error");
  if (errors.length) throw new Error(errors.map(formatItem).join("\n"));

  return serveBuilt(projectDir, built.widgets, dashUrl, progress, note);
}

/** Serves widgets that are already built: fetches the stage and starts the stage server. */
export async function serveBuilt(
  projectDir: string,
  builtWidgets: BuiltWidget[],
  dashUrl: string,
  progress: (message: string) => void,
  note: (line: string) => void,
): Promise<HarnessServer> {
  const cacheRoot = stageCacheRoot(dashUrl);
  const distDir = resolve(projectDir, "dist");
  const widgets = builtWidgets.map((w) => w.name).sort();
  const manifestPath = (name: string) => distPaths(projectDir, name).manifest;
  const withCss = new Set(widgets.filter((name) => existsSync(distPaths(projectDir, name).css)));

  progress(`Fetching the stage from ${dashUrl}...`);
  const stage = await fetchStage(dashUrl, cacheRoot, "*", note);
  for (const widget of builtWidgets) {
    assertWidgetSdk(stage, widget.name, widget.manifest.sdkVersion);
    assertExampleSetup(stage, widget.name, widget.manifest.examples ?? []);
  }

  // An older dash's stage refuses a parameter it does not list.
  const withFiles = new Set(
    stage.params.has("files")
      ? widgets.filter((name) => existsSync(resolve(distDir, name, "files")))
      : [],
  );

  const base = "http://127.0.0.1/index.html";
  const board = widgets.map((name) => ({
    name,
    stageQuery: new URL(
      stageUrl({ base, withCss, withFiles }, { widget: name, ex: -1, theme: "light" }),
    ).search.slice(1),
  }));
  const server = startStageServer({
    files: readStage(stage),
    distDir,
    widgets,
    manifestPath,
    board,
  });
  return {
    base: `${server.origin}/index.html`,
    origin: server.origin,
    board: `${server.origin}/board.html`,
    rebuilt: server.rebuilt,
    distDir,
    widgets,
    sdkVersion: stage.sdkVersion,
    withCss,
    withFiles,
    close: server.stop,
  };
}
