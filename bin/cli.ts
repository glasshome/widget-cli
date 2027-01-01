#!/usr/bin/env bun
import { resolve } from "node:path";
import { intro } from "@clack/prompts";
import pkg from "../package.json";
import { bunFloorVerdict } from "../src/cli/bun-floor";
import { parseCommand, renderHelp } from "../src/cli/commands";
import { CLI_BIN } from "../src/cli/names";
import { findProject } from "../src/cli/project";
import { finish } from "../src/cli/report";
import { lintSource } from "../src/utils/lint-source";
import { getCliVersion, notifyCliUpdate, notifySdkUpdate } from "../src/utils/version";

const argv = process.argv.slice(2);
const floor = bunFloorVerdict(Bun.version, pkg.engines.bun);
if (floor.kind === "refuse") {
  finish(
    {
      refusal: {
        code: floor.code,
        message: `Bun ${Bun.version} is below ${pkg.engines.bun}.`,
        next: floor.next,
      },
      items: [],
    },
    { json: argv.includes("--json") },
  );
}
const parsed = parseCommand(argv);

if (!parsed.ok) finish({ refusal: parsed.refusal, items: [] }, { json: argv.includes("--json") });

const { command, flags } = parsed;

if (command === "help") {
  console.log(renderHelp());
  finish({ items: [] }, {});
}

if (command === "version") {
  console.log(getCliVersion());
  finish({ items: [] }, {});
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const names = strings(flags.name);
const only = names.length > 0 ? names : undefined;
const explicitDir = str(flags.dir);
const json = flags.json === true;

function resolveWidgetDir(): string {
  const found = findProject(resolve(process.cwd(), explicitDir ?? "."));
  if (!found.ok) finish({ refusal: found.refusal, items: [] }, { json });
  return found.root;
}

if (!json) {
  intro(`${CLI_BIN} ${command}`);
  await notifyCliUpdate();
}

switch (command) {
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

  case "build": {
    const widgetDir = resolveWidgetDir();
    if (!json) await notifySdkUpdate(widgetDir);
    const { builtLine, runBuild } = await import("../src/build/run-build");
    const result = await runBuild(widgetDir, { only });
    if (!json) for (const widget of result.widgets) console.log(builtLine(widget));
    const lint = result.refusal ? [] : lintSource(widgetDir, only);
    finish({ ...result, items: [...result.items, ...lint] }, { json });
    break;
  }

  case "dev": {
    const widgetDir = resolveWidgetDir();
    if (flags.png === true) await notifySdkUpdate(widgetDir);
    const { runDev } = await import("../src/commands/dev");
    finish(
      await runDev(widgetDir, {
        dash: str(flags.dash),
        reAuth: flags["re-auth"] === true,
        only,
        png: flags.png === true,
        isolate: flags.isolate === true,
        sweep: {
          sizes: str(flags.sizes),
          theme: str(flags.theme),
          example: str(flags.example),
          at: str(flags.at),
          config: str(flags.config),
          service: strings(flags.service),
          click: str(flags.click),
          sheet: str(flags.sheet),
          eval: str(flags.eval),
        },
      }),
      { json },
    );
    break;
  }

  case "publish": {
    const { runPublish } = await import("../src/commands/publish");
    finish(
      await runPublish(resolveWidgetDir(), {
        hub: str(flags.hub),
        name: str(flags.name),
        bump: str(flags.bump),
        scope: str(flags.scope),
        minSdk: str(flags["min-sdk"]),
        allowPrereleaseDash: flags["allow-prerelease-dash"] === true,
        reAuth: flags["re-auth"] === true,
        notes: str(flags.notes),
        notesFile: str(flags["notes-file"]),
      }),
      { json },
    );
    break;
  }

  case "upgrade": {
    const { runUpgrade } = await import("../src/upgrade/run");
    const { formatUpgradeHead, formatUpgradeTail } = await import("../src/upgrade/report");
    const result = await runUpgrade(resolveWidgetDir(), {
      to: str(flags.to),
      dry: flags.dry === true,
      allowDirty: flags["allow-dirty"] === true,
    });
    finish(result, {
      json,
      head: formatUpgradeHead(result),
      tail: formatUpgradeTail(result),
    });
    break;
  }
}
