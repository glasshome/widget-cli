import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { log, spinner } from "@clack/prompts";
import {
  formatSchemaError,
  isSidecarLocale,
  nameRefusal,
  publishManifestSchema,
  requiresCapabilities,
  satisfiesSdk,
} from "@glasshome/widget-contract";
import { parseCatalog } from "@glasshome/widget-contract/i18n";
import {
  reservedKeysLeftOut,
  reservedLocaleRefusals,
  reservedRefusals,
} from "@glasshome/widget-contract/catalog-reserved";
import semver from "semver";
import {
  discoverWidgets,
  formatBytes,
  getWidgetBundleInfo,
  readManifest,
  readRegistry,
  type WidgetManifest,
} from "../utils/manifest";
import { localeFiles, readAuthorEnglish } from "../utils/catalogs";
import { findTCalls } from "../utils/t-calls";
import { widgetSourceFiles } from "../utils/lint-source";
import { getInstalledSdkVersion } from "../utils/sdk-version";

interface ValidationResult {
  passed: boolean;
  errors: string[];
  warnings: string[];
}

function validateManifest(manifest: WidgetManifest, installedSdk: string | null): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const hasValidMinSize =
    !!manifest.minSize &&
    typeof manifest.minSize.w === "number" &&
    typeof manifest.minSize.h === "number";
  const hasValidMaxSize =
    !!manifest.maxSize &&
    typeof manifest.maxSize.w === "number" &&
    typeof manifest.maxSize.h === "number";

  // Canonical publish-time validation shared with the Hub.
  const schemaResult = publishManifestSchema.safeParse(manifest);
  if (!schemaResult.success) {
    errors.push(`Manifest schema: ${formatSchemaError(schemaResult.error)}`);
    const capabilities = (manifest as { capabilities?: unknown }).capabilities;
    if (
      manifest.sdkVersion &&
      requiresCapabilities(manifest.sdkVersion) &&
      capabilities === undefined
    ) {
      errors.push(
        `sdkVersion "${manifest.sdkVersion}" only admits SDK >= 1.0.0, so manifest.json must declare "capabilities", use [] if the widget never reads or controls Home Assistant`,
      );
    }
  }

  // The range must admit the SDK actually resolved in node_modules. Comparing
  // it against the range declared in package.json only compares a claim with
  // itself: both said "^0.2.0" while the build ran on 1.7.0, and it passed.
  // An error, not a warning: a pre-1.0 range also excuses the widget from
  // declaring capabilities, so a stale one silently leaves the 1.x contract.
  if (
    installedSdk &&
    manifest.sdkVersion &&
    manifest.sdkVersion !== "*" &&
    semver.validRange(manifest.sdkVersion) &&
    !satisfiesSdk(installedSdk, manifest.sdkVersion)
  ) {
    errors.push(
      `sdkVersion "${manifest.sdkVersion}" excludes the installed SDK ${installedSdk}, so it claims a compatibility it was not built for; \`bun widget publish\` sets it from the built bundle`,
    );
  }

  // INS-05: "*" sdkVersion is rejected at publish time, authors must declare
  // a real range (e.g. "^0.3.0"). Installed widgets that already ship "*" are
  // still tolerated by the loader with a warn-and-mount, but new publishes
  // are blocked here.
  if (manifest.sdkVersion === "*") {
    errors.push(
      `sdkVersion "*" is not allowed, declare a semver range (e.g. "^0.3.0") to opt into host compatibility checks`,
    );
  }

  // Size validation (cross-field checks the schema does not cover)
  if (
    manifest.defaultSize &&
    (typeof manifest.defaultSize.w !== "number" || typeof manifest.defaultSize.h !== "number")
  ) {
    errors.push("defaultSize must be an object with numeric w and h properties");
  }
  if (hasValidMinSize && hasValidMaxSize) {
    if (manifest.minSize.w > manifest.maxSize.w || manifest.minSize.h > manifest.maxSize.h) {
      errors.push("minSize must be less than or equal to maxSize");
    }
    if (manifest.defaultSize) {
      if (
        manifest.defaultSize.w < manifest.minSize.w ||
        manifest.defaultSize.h < manifest.minSize.h ||
        manifest.defaultSize.w > manifest.maxSize.w ||
        manifest.defaultSize.h > manifest.maxSize.h
      ) {
        errors.push("defaultSize must be within minSize and maxSize bounds");
      }
    }
  }

  // Schema validation
  if (manifest.schema) {
    if (typeof manifest.schema !== "object") {
      errors.push("Schema must be an object");
    } else {
      if ((manifest.schema as Record<string, unknown>).type !== "object") {
        warnings.push('Schema type should be "object"');
      }
      if (
        !(manifest.schema as Record<string, unknown>).properties ||
        typeof (manifest.schema as Record<string, unknown>).properties !== "object"
      ) {
        warnings.push("Schema should have a properties object");
      }
    }

    // Check defaultConfig matches schema properties
    if (manifest.defaultConfig && (manifest.schema as Record<string, unknown>).properties) {
      const schemaKeys = Object.keys(
        (manifest.schema as Record<string, unknown>).properties as Record<string, unknown>,
      );
      const configKeys = Object.keys(manifest.defaultConfig);
      for (const key of configKeys) {
        if (!schemaKeys.includes(key)) {
          warnings.push(`defaultConfig key "${key}" is not defined in schema properties`);
        }
      }
    }
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
  };
}

type Findings = Pick<ValidationResult, "errors" | "warnings">;

function manifestTextFindings(manifest: WidgetManifest, english: Record<string, string>): Findings {
  const errors = reservedRefusals(manifest, english).map(
    (refusal) => `Reserved key "${refusal.key}": ${refusal.reason}`,
  );
  const warnings = reservedKeysLeftOut(manifest).map(
    (key) =>
      `Reserved key "${key}" stays English in every language: translations carry plain text only, without {, <, tabs or past the length limit`,
  );
  const names = [manifest.name, (manifest as { displayName?: string }).displayName];
  for (const value of names) {
    const refusal = typeof value === "string" ? nameRefusal(value) : null;
    if (refusal) errors.push(`Widget name "${value}": ${refusal}`);
  }
  return { errors, warnings };
}

function localeFileFindings(
  file: { tag: string; path: string },
  manifest: WidgetManifest,
  english: Record<string, string>,
): Findings {
  const rel = `locales/${file.tag}.json`;
  if (!isSidecarLocale(file.tag)) {
    return { errors: [`${rel}: "${file.tag}" is not a language GlassHome ships`], warnings: [] };
  }
  const parsed = parseCatalog(readFileSync(file.path, "utf8"));
  if (!parsed.ok) return { errors: [`${rel}: ${JSON.stringify(parsed.error)}`], warnings: [] };
  if (file.tag === "en") return { errors: [], warnings: [] };
  const errors = reservedLocaleRefusals(manifest, Object.fromEntries(parsed.value)).map(
    (refusal) => `${rel}: reserved key "${refusal.key}": ${refusal.reason}`,
  );
  const warnings = [...parsed.value.keys()]
    .filter((key) => !Object.hasOwn(english, key) && !key.startsWith("manifest."))
    .map((key) => `${rel}: key "${key}" is not in locales/en.json`);
  return { errors, warnings };
}

function sourceCallFindings(cwd: string, slug: string, english: Record<string, string>): Findings {
  const findings: Findings = { errors: [], warnings: [] };
  for (const file of widgetSourceFiles(cwd, slug)) {
    if (!/\.tsx?$/.test(file)) continue;
    const rel = relative(cwd, file);
    for (const call of findTCalls(rel, readFileSync(file, "utf8"))) {
      if (call.key === null) {
        findings.warnings.push(
          `${rel}:${call.line} t() takes a key that is not a literal, so it is not checked`,
        );
      } else if (!Object.hasOwn(english, call.key)) {
        findings.errors.push(`${rel}:${call.line} t("${call.key}") is not in locales/en.json`);
      }
    }
  }
  return findings;
}

export function validateCatalogs(cwd: string, slug: string, manifest: WidgetManifest): Findings {
  const errors: string[] = [];
  let english: Record<string, string> = {};
  try {
    english = readAuthorEnglish(cwd, slug);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  const phases = [
    manifestTextFindings(manifest, english),
    ...localeFiles(resolve(cwd, "src", slug, "locales")).map((file) =>
      localeFileFindings(file, manifest, english),
    ),
    sourceCallFindings(cwd, slug, english),
  ];
  return {
    errors: [...errors, ...phases.flatMap((p) => p.errors)],
    warnings: phases.flatMap((p) => p.warnings),
  };
}

export async function runValidate(
  cwd: string,
  widgetName?: string,
  options?: { quiet?: boolean },
): Promise<boolean> {
  const quiet = options?.quiet ?? false;
  const widgets = discoverWidgets(cwd);

  if (widgets.length === 0) {
    log.error("No widgets found in src/. Each widget needs a manifest.json.");
    return false;
  }

  const toValidate = widgetName ? widgets.filter((w) => w === widgetName) : widgets;

  if (widgetName && toValidate.length === 0) {
    log.error(`Widget "${widgetName}" not found. Available: ${widgets.join(", ")}`);
    return false;
  }

  // Auto-build if dist/ is missing
  const distDir = resolve(cwd, "dist");
  if (!existsSync(distDir)) {
    const s = spinner();
    s.start("Building widgets (dist/ not found)...");
    const proc = Bun.spawn(["bun", "run", "build"], { cwd, stdout: "pipe", stderr: "pipe" });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      s.stop("Build failed");
      log.error(stderr);
      return false;
    }
    s.stop("Build complete");
  }

  let allPassed = true;

  const failed: string[] = [];

  const installedSdk = getInstalledSdkVersion(cwd);

  for (const name of toValidate) {
    if (!quiet) log.step(name);

    // Read and validate manifest.json
    let manifest: WidgetManifest;
    try {
      manifest = readManifest(cwd, name);
    } catch (err) {
      if (!quiet)
        log.error(`  Failed to read manifest: ${err instanceof Error ? err.message : String(err)}`);
      failed.push(name);
      allPassed = false;
      continue;
    }

    const result = validateManifest(manifest, installedSdk);
    const built = readRegistry(cwd)?.widgets.find((w) => w.bundleUrl === `./${name}.js`);
    const catalogs = validateCatalogs(cwd, name, { ...manifest, ...built });
    result.errors.push(...catalogs.errors);
    result.warnings.push(...catalogs.warnings);
    result.passed = result.errors.length === 0;

    if (result.errors.length > 0) {
      for (const err of result.errors) {
        if (!quiet) log.error(`  - ${err}`);
      }
    }

    if (!quiet && result.warnings.length > 0) {
      for (const warn of result.warnings) {
        log.warn(`  - ${warn}`);
      }
    }

    // Check bundle exists
    const bundlePath = resolve(cwd, "dist", `${name}.js`);
    if (!existsSync(bundlePath)) {
      if (!quiet) log.error(`  - dist/${name}.js not found`);
      allPassed = false;
      failed.push(name);
    } else if (!quiet) {
      try {
        const info = getWidgetBundleInfo(cwd, name);
        log.info(`  Bundle: ${formatBytes(info.raw)} (${formatBytes(info.gzip)} gzipped)`);
      } catch {
        // Ignore size reporting errors
      }
    }

    if (result.passed) {
      if (!quiet) log.success(`  ${name}: passed`);
    } else {
      if (!quiet) log.error(`  ${name}: failed`);
      failed.push(name);
      allPassed = false;
    }
  }

  // Validate registry.json
  const registry = readRegistry(cwd);
  if (!registry) {
    if (!quiet) log.error("dist/registry.json not found");
    allPassed = false;
  } else {
    const registryTags = new Set(registry.widgets.map((w) => w.bundleUrl));
    for (const name of toValidate) {
      if (!registryTags.has(`./${name}.js`)) {
        if (!quiet) log.error(`  Widget "${name}" not listed in registry.json`);
        allPassed = false;
      }
    }
    if (!quiet) log.info(`Registry: ${registry.widgets.length} widget(s)`);
  }

  // Quiet callers (publish) get a one-line summary; interactive runs let the
  // caller's outro own the final banner so it isn't printed twice.
  if (quiet) {
    if (allPassed) {
      log.success(`Validated ${toValidate.length} widget(s)`);
    } else {
      log.error(`Validation failed for: ${failed.join(", ")}`);
    }
  }

  return allPassed;
}
