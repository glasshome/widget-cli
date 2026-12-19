import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emitCatalogs } from "./catalogs";
import type { WidgetManifest } from "./manifest";

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const DEFAULT_SCHEMA = { type: "object", properties: {} };

function fixture(): string {
  root = mkdtempSync(join(tmpdir(), "catalogs-"));
  mkdirSync(join(root, "src", "climate", "locales"), { recursive: true });
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "src", "climate", "locales", "en.json"), '{"hi":"Hello"}');
  writeFileSync(join(root, "src", "climate", "locales", "fr.json"), '{"hi":"Bonjour"}');
  writeFileSync(join(root, "src", "climate", "locales", "en-XA.json"), '{"hi":"Hello"}');
  return root;
}

function climate(schema: Record<string, unknown> = DEFAULT_SCHEMA) {
  const manifest = {
    name: "Climate",
    minSize: { w: 1, h: 1 },
    maxSize: { w: 2, h: 2 },
    sdkVersion: "^2.0.0",
    schema,
  } as WidgetManifest;
  return { name: "climate", manifest };
}

const read = (cwd: string, file: string) =>
  JSON.parse(readFileSync(join(cwd, "dist", "climate", "locales", file), "utf8"));

describe("emitCatalogs", () => {
  test("en.json holds the author keys and the reserved manifest keys", () => {
    const cwd = fixture();
    emitCatalogs(cwd, climate());
    expect(read(cwd, "en.json")).toEqual({ hi: "Hello", "manifest.name": "Climate" });
  });

  test("other sidecar locales are copied; en-XA is not", () => {
    const cwd = fixture();
    emitCatalogs(cwd, climate());
    expect(read(cwd, "fr.json")).toEqual({ hi: "Bonjour" });
    expect(existsSync(join(cwd, "dist", "climate", "locales", "en-XA.json"))).toBe(false);
  });

  test("a widget with no locales folder still ships its reserved keys", () => {
    const cwd = fixture();
    rmSync(join(cwd, "src", "climate", "locales"), { recursive: true });
    emitCatalogs(cwd, climate());
    expect(read(cwd, "en.json")).toEqual({ "manifest.name": "Climate" });
  });

  test("SDK field presets land as reserved config keys", () => {
    const schema = {
      type: "object",
      properties: {
        title: { type: "string", title: "Title", description: "Optional display name override" },
        entities: { type: "array", title: "Entities", items: { type: "string" } },
        area: { type: "string", title: "Area", formType: "area-picker" },
      },
    };
    const cwd = fixture();
    emitCatalogs(cwd, climate(schema));
    const en = read(cwd, "en.json");
    expect(en["manifest.config.title.title"]).toBe("Title");
    expect(en["manifest.config.entities.title"]).toBe("Entities");
    expect(en["manifest.config.area.title"]).toBe("Area");
    expect(en["manifest.config.title.description"]).toBe("Optional display name override");
  });

  test("an author file that does not parse fails the build, naming the file", () => {
    const cwd = fixture();
    writeFileSync(join(cwd, "src", "climate", "locales", "en.json"), "{oops");
    expect(() => emitCatalogs(cwd, climate())).toThrow(
      "src/climate/locales/en.json does not parse",
    );
    writeFileSync(join(cwd, "src", "climate", "locales", "en.json"), "{}");
    writeFileSync(join(cwd, "src", "climate", "locales", "fr.json"), "[]");
    expect(() => emitCatalogs(cwd, climate())).toThrow(
      "src/climate/locales/fr.json does not parse",
    );
  });
});

describe("emitCatalogs with a shared folder", () => {
  function shared(cwd: string) {
    mkdirSync(join(cwd, "src", "common", "locales"), { recursive: true });
    writeFileSync(
      join(cwd, "src", "common", "locales", "en.json"),
      '{"group.all-on":"All on","colour.warm":"Warm","mode.heat":"Heat"}',
    );
    writeFileSync(join(cwd, "src", "common", "group.ts"), 'export const ON = "group.all-on";\n');
    writeFileSync(join(cwd, "src", "common", "colour.ts"), 'export const W = "colour.warm";\n');
    writeFileSync(
      join(cwd, "src", "common", "mode.ts"),
      "export const m = (x) => t(`mode.${x}`);\n",
    );
    writeFileSync(join(cwd, "src", "climate", "index.tsx"), 'import "../common/group";\n');
  }

  test("a widget importing one shared file carries only that file's keys", () => {
    const cwd = fixture();
    shared(cwd);
    emitCatalogs(cwd, climate(), ["common"], ["common/group.ts"]);
    expect(read(cwd, "en.json")).toEqual({
      hi: "Hello",
      "group.all-on": "All on",
      "manifest.name": "Climate",
    });
  });

  test("a key the code builds from a head stays merged", () => {
    const cwd = fixture();
    shared(cwd);
    emitCatalogs(cwd, climate(), ["common"], ["common/mode.ts"]);
    expect(Object.keys(read(cwd, "en.json"))).toContain("mode.heat");
    expect(Object.keys(read(cwd, "en.json"))).not.toContain("colour.warm");
  });
});
