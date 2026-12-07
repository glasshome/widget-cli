import { log, spinner } from "@clack/prompts";
import { buildWidgets } from "../build/vite";
import { bundleUrlSlug } from "../build/vite/dist-layout";
import { emitCatalogs } from "../utils/catalogs";
import { readRegistry } from "../utils/manifest";
import { lintAndReport } from "../utils/lint-source";
import { withQuietStdout } from "../utils/quiet";
import { emitFiles } from "../utils/sidecars";
import { typecheckAndReport } from "../utils/typecheck";
import { widgetBuildOptions } from "../utils/widget-build";

export async function runBuild(cwd: string): Promise<void> {
  const check = spinner();
  check.start("Checking types...");
  const typesOk = typecheckAndReport(cwd);
  check.stop(typesOk ? "Types checked" : "Typecheck failed");
  if (!typesOk) process.exit(1);

  const s = spinner();
  s.start("Building widgets...");

  try {
    const options = await widgetBuildOptions(cwd);
    process.chdir(cwd);
    await withQuietStdout(() => buildWidgets({ srcDir: "src", outDir: "dist", ...options }));
    emitCatalogs(cwd);
    for (const widget of readRegistry(cwd)?.widgets ?? []) {
      emitFiles(cwd, bundleUrlSlug(widget.bundleUrl));
    }
    s.stop("Build complete");
    lintAndReport(cwd);
  } catch (err) {
    s.stop("Build failed");
    log.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
