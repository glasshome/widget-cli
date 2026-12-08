#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { intro, log, outro } from "@clack/prompts";
import { CLI_BIN } from "../src/cli/names";
import { findProject } from "../src/cli/project";
import { finish } from "../src/cli/report";
import { lintSource } from "../src/utils/lint-source";
import { notifyCliUpdate, notifySdkUpdate } from "../src/utils/version";

function resolveWidgetDir(): string {
  const found = findProject(resolve(process.cwd(), explicitDir ?? "."));
  if (!found.ok) finish({ refusal: found.refusal, items: [] }, { json });
  return found.root;
}

const HELP = `
glasshome-widget [--dir <path>] [--json] <command> [options]

Commands:
  create                 Create a widget project (default when no project found)
                         --name <widget> --description <text> [--scope <scope>] [--dir <folder>] [--yes]
                         --dir is the new folder (./<name> by default); --yes installs and runs git init
  add                    Add a widget to the project: --name <widget> --description <text>
  build [name...]        Typecheck, build and check widgets into dist/<widget>/
                         --json prints the result as JSON
  dev [name...]          Rebuild on every save; with --dash <url> also upload to a running dashboard
                         --re-auth discards stored credentials and re-runs device approval
  preview [name...]      Screenshot widgets' examples (light + dark) into preview/
                         --isolate gives every render its own browser process
                         --dash <url> runs the stage that dash serves (default https://demo.glasshome.app)
                         --sizes <WxH,...|grid> renders at pixel sizes into preview/sweep/, with a
                           contact sheet per example (grid: common dashboard sizes)
                         --theme light|dark, --example <n,...> narrow the render
                         --config <json> merges over the example's config
                         --service <domain.service|entity_id|json> changes demo state first (repeatable)
                         --at <iso time> sets the clock, --click <selector> taps before the shot
                         --eval <expr> prints an expression per render (root = widget shadow root)
                         --sheet <tab> opens the widget's dialog on that tab (controls, settings) first
  publish                Build and publish a widget to the Hub (logs in when it must)
                         --bump patch|minor|major  the Hub assigns the version from it
                         --name <widget> needed when the project holds several widgets
                         --scope <scope> defaults to the package name's scope (@scope/name)
                         --min-sdk <range> raises the sdkVersion floor above the derived one
                         --hub <url> publishes to another Hub
                         --re-auth discards the stored login and logs in again
                         --allow-prerelease-dash publishes when only a beta or rc Dash runs it
  validate, info         Run build
  upgrade                Upgrade @glasshome/widget-sdk within its major, SDK 1 to SDK 2 (or --to <version>)
  migrate config         Rewrite widgets' raw-zod config to defineConfig + field.*
                         --name <widget> targets one; --dry previews without writing
  help                   Show this help message

Examples:
  glasshome-widget                              Create a new widget project
  glasshome-widget create --name porch --description "Porch lights" --scope ada --yes
  glasshome-widget add
  glasshome-widget add --name plant --description "How thirsty the plant is"
  glasshome-widget build
  glasshome-widget dev
  glasshome-widget dev --dash http://localhost:3333
  glasshome-widget preview
  glasshome-widget preview clock
  glasshome-widget preview light --sizes 150x156,340x242 --theme dark
  glasshome-widget preview clock --at 2026-06-15T21:00:00 --config '{"style":"analog"}'
  glasshome-widget build clock --json
  glasshome-widget publish
  glasshome-widget publish --name light --bump patch
  glasshome-widget publish --name light --bump minor --scope glasshome
  glasshome-widget upgrade
  glasshome-widget upgrade --to 2.0.0
  glasshome-widget publish --dir packages/widgets
`.trim();

import { parseArgs } from "node:util";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    dir: { type: "string" },
    json: { type: "boolean" },
    yes: { type: "boolean" },
    name: { type: "string" },
    description: { type: "string" },
    bump: { type: "string" },
    scope: { type: "string" },
    to: { type: "string" },
    hub: { type: "string" },
    "min-sdk": { type: "string" },
    "re-auth": { type: "boolean" },
    "allow-prerelease-dash": { type: "boolean" },
    isolate: { type: "boolean" },
    dash: { type: "string" },
    sizes: { type: "string" },
    theme: { type: "string" },
    example: { type: "string" },
    at: { type: "string" },
    config: { type: "string" },
    service: { type: "string", multiple: true },
    click: { type: "string" },
    sheet: { type: "string" },
    eval: { type: "string" },
    dry: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
  allowPositionals: true,
  strict: false,
});

// strict:false widens every flag to string | boolean | undefined; a bare
// `--flag` with no value parses as `true`, which no string option accepts.
const str = (v: string | boolean | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;

const explicitDir = str(flags.dir);
const [command, ...args] = positionals;

if (command === "help" || flags.help) {
  console.log(HELP);
  process.exit(0);
}

// No command: if inside a widget project show help, otherwise run create
const effectiveCommand = command ?? (existsSync(resolve(process.cwd(), "src")) ? "help" : "create");

if (effectiveCommand === "help") {
  console.log(HELP);
  process.exit(0);
}

const json = flags.json === true;

if (!json) {
  intro(`${CLI_BIN} ${effectiveCommand}`);
  // Best-effort, throttled nudge when a newer CLI is on npm. Never blocks.
  await notifyCliUpdate();
}

switch (effectiveCommand) {
  case "create": {
    const { runCreate } = await import("../src/commands/create");
    finish(
      await runCreate(process.cwd(), {
        name: str(flags.name),
        description: str(flags.description),
        scope: str(flags.scope),
        yes: flags.yes === true,
        dir: explicitDir,
      }),
      { json },
    );
    break;
  }

  case "add": {
    const { runAdd } = await import("../src/commands/add");
    finish(
      await runAdd(resolveWidgetDir(), {
        name: str(flags.name),
        description: str(flags.description),
      }),
      { json },
    );
    break;
  }

  case "build":
  case "validate":
  case "info": {
    const widgetDir = resolveWidgetDir();
    if (!json) await notifySdkUpdate(widgetDir);
    const { builtLine, runBuild } = await import("../src/build/run-build");
    const result = await runBuild(widgetDir, { only: args.length > 0 ? args : undefined });
    if (!json) for (const widget of result.widgets) console.log(builtLine(widget));
    const lint = result.refusal ? [] : lintSource(widgetDir, args.length > 0 ? args : undefined);
    finish({ ...result, items: [...result.items, ...lint] }, { json });
    break;
  }

  case "dev": {
    const widgetDir = resolveWidgetDir();
    const { runDev } = await import("../src/commands/dev");
    const result = await runDev(widgetDir, {
      dash: str(flags.dash),
      reAuth: flags["re-auth"] === true,
      only: args.length > 0 ? args : undefined,
    });
    finish(result, { json });
    break;
  }

  case "preview": {
    const widgetDir = resolveWidgetDir();
    await notifySdkUpdate(widgetDir);
    const { runPreview, runSweepPreview, wantsSweep } = await import("../src/commands/preview");
    const sweep = {
      sizes: flags.sizes,
      theme: str(flags.theme),
      example: str(flags.example),
      at: str(flags.at),
      config: str(flags.config),
      service: flags.service?.flatMap((s) => str(s) ?? []),
      click: str(flags.click),
      sheet: str(flags.sheet),
      eval: str(flags.eval),
    };
    const dash = str(flags.dash);
    if (wantsSweep(sweep)) await runSweepPreview(widgetDir, args, sweep, dash);
    else await runPreview(widgetDir, args, flags.isolate === true, dash);
    break;
  }

  case "publish": {
    const { runPublish } = await import("../src/commands/publish");
    const result = await runPublish(resolveWidgetDir(), {
      hub: str(flags.hub),
      name: str(flags.name),
      bump: str(flags.bump),
      scope: str(flags.scope),
      minSdk: str(flags["min-sdk"]),
      allowPrereleaseDash: flags["allow-prerelease-dash"] === true,
      reAuth: flags["re-auth"] === true,
    });
    finish(result, { json });
    break;
  }

  case "upgrade": {
    const { runUpgrade } = await import("../src/commands/upgrade");
    await runUpgrade(resolveWidgetDir(), { to: str(flags.to) });
    outro("Done");
    break;
  }

  case "migrate": {
    const target = args[0];
    if (!target) {
      log.error("Missing target. Usage: glasshome-widget migrate config [--name <widget>] [--dry]");
      process.exit(1);
    }
    const { runMigrate } = await import("../src/commands/migrate");
    const ok = await runMigrate(resolveWidgetDir(), target, {
      dry: flags.dry === true,
      name: str(flags.name),
    });
    outro(ok ? "Done" : "Migration failed");
    process.exit(ok ? 0 : 1);
    break;
  }

  default: {
    log.error(`Unknown command: ${command}`);
    console.log(HELP);
    process.exit(1);
  }
}
