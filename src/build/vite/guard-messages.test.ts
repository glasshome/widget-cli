import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Plugin } from "vite";
import {
  guestSurfaceGuard,
  isWidgetExternal,
  syncLayerImportGuard,
  uiImportGuard,
} from "./import-guards";

const SENTENCE = "Coming from SDK 1? Run bunx @glasshome/widget-cli@1 upgrade.";
const tmpDir = mkdtempSync(join(import.meta.dir, ".guard-messages-test-"));

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

async function refusal(name: string, source: string, plugin: Plugin) {
  const entry = join(tmpDir, `${name}.js`);
  writeFileSync(entry, source);
  const config = {
    configFile: false as const,
    logLevel: "silent" as const,
    plugins: [plugin],
    build: {
      outDir: join(tmpDir, "dist"),
      emptyOutDir: false,
      write: false,
      lib: { entry, formats: ["es" as const], fileName: name },
      rollupOptions: { external: isWidgetExternal },
    },
  };
  return build(config).then(
    () => "",
    (err: Error) => err.message,
  );
}

describe("guard messages name the upgrade command", () => {
  test("guest-surface", async () => {
    const message = await refusal(
      "guest",
      'import { hydrate } from "@solidjs/web";\nexport default hydrate;',
      guestSurfaceGuard(),
    );
    expect(message).toContain(SENTENCE);
  });

  test("sync-layer-import", async () => {
    const message = await refusal(
      "sync",
      'import { state } from "@glasshome/sync-layer";\nexport default state;',
      syncLayerImportGuard(),
    );
    expect(message).toContain(SENTENCE);
  });

  test("ui-import", async () => {
    const message = await refusal(
      "ui",
      'import { Badge } from "@glasshome/ui";\nexport default Badge;',
      uiImportGuard(undefined, "^2.0.0"),
    );
    expect(message).toContain(SENTENCE);
  });
});
