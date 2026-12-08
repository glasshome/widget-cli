import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lintSource } from "./lint-source";

let root: string | undefined;

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe("lintSource", () => {
  test("storage use is reported with the door to use", () => {
    root = mkdtempSync(join(tmpdir(), "lint-source-"));
    mkdirSync(join(root, "src", "neon"), { recursive: true });
    writeFileSync(join(root, "src", "neon", "index.tsx"), 'localStorage.setItem("k", "v");');
    const findings = lintSource(root, ["neon"]);
    expect(findings.map((f) => f.message)).toContain(
      "localStorage and sessionStorage are in memory and empty after every reload; keep what must last with useWidgetState (widget-sdk 1.28.0 and later).",
    );
    expect(findings[0]?.rule).toBe("LINT-raw-storage");
  });

  test("a zod import is one finding that names field.* and the accept function", () => {
    root = mkdtempSync(join(tmpdir(), "lint-source-"));
    mkdirSync(join(root, "src", "neon"), { recursive: true });
    writeFileSync(join(root, "src", "neon", "index.tsx"), 'import { z } from "zod";');
    expect(lintSource(root, ["neon"])).toEqual([
      {
        status: "warn",
        file: "src/neon/index.tsx",
        line: 1,
        rule: "LINT-zod-import",
        message: "zod bundled into a widget adds about 290 KB to every realm it loads in.",
        fix: "Use field.* for settings and an accept function for useWidget().state.",
        doc: "https://glasshome.app/md/widgets/widget-cli#lint-zod-import",
      },
    ]);
  });

  test("the old icon import is reported with its replacement", () => {
    root = mkdtempSync(join(tmpdir(), "lint-source-"));
    mkdirSync(join(root, "src", "neon"), { recursive: true });
    writeFileSync(
      join(root, "src", "neon", "index.tsx"),
      'import { Icon } from "@iconify-icon/solid";',
    );
    const findings = lintSource(root, ["neon"]);
    expect(findings.map((f) => f.rule)).toEqual(["LINT-icon-import"]);
    expect(findings[0]?.message).toContain("iconify-icon is deprecated");
  });

  test("a name that is not a widget is skipped", () => {
    root = mkdtempSync(join(tmpdir(), "lint-source-"));
    mkdirSync(join(root, "src", "neon"), { recursive: true });
    expect(lintSource(root, ["missing"])).toEqual([]);
  });
});

describe("locale-less formatting", () => {
  const lint = (source: string) => {
    root = mkdtempSync(join(tmpdir(), "lint-source-"));
    mkdirSync(join(root, "src", "neon"), { recursive: true });
    writeFileSync(join(root, "src", "neon", "index.tsx"), source);
    return lintSource(root, ["neon"]);
  };

  test("toLocaleString with no locale warns and names formatNumber", () => {
    const findings = lint("const s = x.toLocaleString();");
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "LINT-locale-string",
      fix: "Format through useTranslation().formatNumber.",
    });
  });

  test("toLocaleString with a locale is quiet", () => {
    expect(lint('const s = x.toLocaleString("de-DE");')).toEqual([]);
  });

  test("a locale-less Intl formatter warns", () => {
    expect(lint("new Intl.NumberFormat().format(1);")).toHaveLength(1);
    expect(lint("new Intl.DateTimeFormat(undefined, { month: 'long' });")).toHaveLength(1);
    expect(lint("new Intl.DateTimeFormat([], { month: 'long' });")).toHaveLength(1);
    expect(lint('new Intl.NumberFormat("fr");')).toEqual([]);
  });

  test("locale-less case conversion warns", () => {
    expect(lint("x.toLocaleUpperCase();")).toHaveLength(1);
    expect(lint('x.toLocaleLowerCase("tr");')).toEqual([]);
  });

  test("localeCompare with one argument warns", () => {
    expect(lint("a.localeCompare(b);")).toHaveLength(1);
    expect(lint('a.localeCompare(b, "de");')).toEqual([]);
    expect(lint("a.localeCompare(b, undefined, { numeric: true });")).toHaveLength(1);
  });

  test("parsing a formatted number warns", () => {
    expect(lint("parseFloat(formatNumber(x));")).toHaveLength(1);
    expect(lint("Number(formatNumber(x));")).toHaveLength(1);
  });

  test("a value whose name starts with format is data, never a formatted number", () => {
    expect(lint("Number(formattedValue);")).toEqual([]);
    expect(lint("parseFloat(formatVersion);")).toEqual([]);
    expect(lint("Number(i18n.formatNumber(x));")).toHaveLength(1);
  });

  test("an empty locale list is no locale", () => {
    expect(lint('d.toLocaleTimeString([], { hour: "2-digit" });')).toHaveLength(1);
    expect(lint("d.toLocaleDateString([]);")).toHaveLength(1);
    expect(lint('d.toLocaleTimeString(["de"], { hour: "2-digit" });')).toEqual([]);
  });
});
