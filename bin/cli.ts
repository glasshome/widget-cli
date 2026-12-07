#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { intro, log, outro } from "@clack/prompts";
import { notifyCliUpdate, notifySdkUpdate } from "../src/utils/version";

function resolveWidgetDir(): string {
  if (explicitDir) {
    const dir = resolve(process.cwd(), explicitDir);
    if (existsSync(resolve(dir, "src"))) return dir;
    log.error(`No src/ directory found in ${dir}`);
    process.exit(1);
  }
  const cwd = process.cwd();
  if (existsSync(resolve(cwd, "src"))) return cwd;
  const sibling = resolve(cwd, "../widgets");
  if (existsSync(resolve(sibling, "src"))) return sibling;
  return cwd;
}

const HELP = `
glasshome-widget <command> [--dir <path>] [options]

Commands:
  create                 Create a new widget project (default when no project found)
  add                    Add a new widget to the project (prompts, or --name <widget> [--description <text>])
  build                  Build all widgets (per-widget, self-contained bundles)
  connect <url>          Connect to a running dashboard for live testing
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
  validate [name]        Validate all widgets or a specific one
  publish [hub-url]      Build and publish a widget to Hub
                         --allow-prerelease-dash publishes when only a beta or rc Dash runs it
                         --lower-floor publishes at a derived sdkVersion floor below the manifest's
  login [hub-url]        Authenticate with GlassHome Hub
  info [name]            Show widget metadata and bundle info
  upgrade                Upgrade @glasshome/widget-sdk within its major (or --to <version>)
  migrate config         Rewrite widgets' raw-zod config to defineConfig + field.*
                         --name <widget> targets one; --dry previews without writing
  help                   Show this help message

Examples:
  glasshome-widget                              Create a new widget project
  glasshome-widget create                       Create a new widget project
  glasshome-widget add
  glasshome-widget add --name plant --description "How thirsty the plant is"
  glasshome-widget build
  glasshome-widget connect http://localhost:3333
  glasshome-widget preview
  glasshome-widget preview clock
  glasshome-widget preview light --sizes 150x156,340x242 --theme dark
  glasshome-widget preview clock --at 2026-06-15T21:00:00 --config '{"style":"analog"}'
  glasshome-widget validate
  glasshome-widget validate clock
  glasshome-widget info
  glasshome-widget info clock
  glasshome-widget publish
  glasshome-widget publish --name light --bump patch
  glasshome-widget publish --name light --bump minor --scope glasshome
  glasshome-widget login
  glasshome-widget login https://my-hub.example.com
  glasshome-widget upgrade
  glasshome-widget upgrade --to 2.0.0
  glasshome-widget publish --dir packages/widgets
`.trim();

import { parseArgs } from "node:util";

const { values: flags, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    dir: { type: "string" },
    name: { type: "string" },
    description: { type: "string" },
    bump: { type: "string" },
    scope: { type: "string" },
    to: { type: "string" },
    "re-auth": { type: "boolean" },
    "allow-prerelease-dash": { type: "boolean" },
    "lower-floor": { type: "boolean" },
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

intro(`glasshome-widget ${effectiveCommand}`);

// Best-effort, throttled nudge when a newer CLI is on npm. Never blocks.
await notifyCliUpdate();

switch (effectiveCommand) {
  case "create": {
    const { runCreate } = await import("../src/commands/create");
    await runCreate();
    outro("Happy building!");
    break;
  }

  case "add": {
    const { runAdd } = await import("../src/commands/add");
    await runAdd(resolveWidgetDir(), {
      name: str(flags.name),
      description: str(flags.description),
    });
    outro("Done");
    break;
  }

  case "build": {
    const widgetDir = resolveWidgetDir();
    await notifySdkUpdate(widgetDir);
    const { runBuild } = await import("../src/commands/build");
    await runBuild(widgetDir);
    outro("Done");
    break;
  }

  case "connect": {
    const url = args[0];
    if (!url) {
      log.error("Missing required argument: <url>");
      log.info("Usage: glasshome-widget connect <dashboard-api-url>");
      process.exit(1);
    }
    const { runConnect } = await import("../src/commands/connect");
    await runConnect(url, resolveWidgetDir(), { reAuth: flags["re-auth"] === true });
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

  case "validate": {
    const widgetName = args[0];
    const widgetDir = resolveWidgetDir();
    await notifySdkUpdate(widgetDir);
    const { runValidate } = await import("../src/commands/validate");
    const passed = await runValidate(widgetDir, widgetName);
    outro(passed ? "All checks passed" : "Validation failed");
    process.exit(passed ? 0 : 1);
    break;
  }

  case "login": {
    const loginHubUrl = args[0];
    const { runLogin } = await import("../src/commands/login");
    try {
      await runLogin(loginHubUrl);
      outro("Done");
    } catch (err) {
      log.error(err instanceof Error ? err.message : "Login failed.");
      process.exit(1);
    }
    break;
  }

  case "publish": {
    const hubUrlArg = args[0];
    const { runPublish } = await import("../src/commands/publish");
    await runPublish(resolveWidgetDir(), hubUrlArg, {
      name: str(flags.name),
      bump: str(flags.bump) as "keep" | "patch" | "minor" | "major" | undefined,
      scope: str(flags.scope),
      allowPrereleaseDash: flags["allow-prerelease-dash"] === true,
      lowerFloor: flags["lower-floor"] === true,
    });
    outro("Done");
    break;
  }

  case "info": {
    const widgetName = args[0];
    const { runInfo } = await import("../src/commands/info");
    await runInfo(resolveWidgetDir(), widgetName);
    outro();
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
