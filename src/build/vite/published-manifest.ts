import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { formatSchemaError, widgetManifestSchema } from "@glasshome/widget-contract";
import { deriveFloor, releasesInChangelog } from "@glasshome/widget-contract/sdk-floor";
import { buildSdkVersion } from "@glasshome/widget-contract/sdk-version";
import { type AuthorManifest, deriveManifest } from "../derive-manifest";
import { widgetDistPaths } from "./dist-layout";
import type { WidgetIntrospection } from "./introspect-core";

const SDK_PKG = "@glasshome/widget-sdk";

export interface InstalledSdk {
  dir: string;
  /** The version this SDK builds as. */
  version: string;
}

export function installedSdk(root: string): InstalledSdk {
  const require = createRequire(join(root, "package.json"));
  const pkgPath = require.resolve(`${SDK_PKG}/package.json`);
  const version = buildSdkVersion(JSON.parse(readFileSync(pkgPath, "utf-8")));
  if (!version) throw new Error(`[widget-sdk] ${pkgPath} declares no version to build against.`);
  return { dir: dirname(pkgPath), version };
}

/** The oldest SDK the bundle runs on, from what it imports and this SDK's export history. */
function sdkFloor(root: string, sdk: InstalledSdk, bundle: string, widgetName: string): string {
  const require = createRequire(join(root, "package.json"));
  const history = JSON.parse(readFileSync(require.resolve(`${SDK_PKG}/export-history`), "utf-8"));
  const changelog = join(sdk.dir, "CHANGELOG.md");
  const releases = existsSync(changelog)
    ? releasesInChangelog(readFileSync(changelog, "utf-8"))
    : "trusted";
  const result = deriveFloor({
    code: readFileSync(bundle, "utf-8"),
    history,
    buildSdk: sdk.version,
    releases,
  });
  switch (result.kind) {
    case "floor":
      return result.floor.replace(/-.*/, "");
    case "refused":
      throw new Error(
        `[widget-sdk] "${widgetName}" imports ${result.names.join(", ")} from ${SDK_PKG}, which SDK ${sdk.version} does not export.`,
      );
    case "incomplete":
      throw new Error(
        `[widget-sdk] The SDK's export history has no entry for ${result.releases.join(", ")}, so "${widgetName}" has no floor. Run scripts/backfill-export-history.ts in the SDK, then rebuild it.`,
      );
    default: {
      const never: never = result;
      return never;
    }
  }
}

/** Writes `<outDir>/<name>/manifest.json`: the definition's manifest with what the build derives. */
export function writePublishedManifest(args: {
  root: string;
  outDir: string;
  name: string;
  sdk: InstalledSdk;
  definition: WidgetIntrospection;
}): void {
  const { definition: def, name } = args;
  const paths = widgetDistPaths(args.outDir, name);
  const floor = sdkFloor(args.root, args.sdk, paths.js, name);
  const derived = def.manifest
    ? deriveManifest({
        folder: name,
        authored: def.manifest as unknown as AuthorManifest,
        defaultConfig: def.defaultConfig,
      })
    : {};
  const parsed = widgetManifestSchema.safeParse({
    ...def.manifest,
    ...derived,
    sdkVersion: `^${floor}`,
    ...(def.schema && { schema: def.schema }),
    defaultConfig: { ...def.defaultConfig, configVersion: def.configVersion },
    configVersion: def.configVersion,
  });
  if (!parsed.success) {
    throw new Error(
      `[widget-sdk] "${name}" has no publishable manifest: ${formatSchemaError(parsed.error)}`,
    );
  }
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.manifest, `${JSON.stringify(parsed.data, null, 2)}\n`);
}
