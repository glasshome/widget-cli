import { expect, test } from "bun:test";
import { cssItems, scanCss } from "./css-reads";

const readable = {
  prefixes: ["--material-", "--widget-"],
  names: ["--foreground"],
  warn: ["--glass-"],
};

test("a private name is an error", () => {
  expect(cssItems(scanCss(".a{color:var(--_material-tint)}", "src/a/a.css"), readable)).toEqual([
    {
      status: "error",
      file: "src/a/a.css",
      line: 1,
      rule: "CSS-private",
      message: "--_material-tint is private to @glasshome/ui.",
      fix: "Read a public name: --material-* or --widget-*.",
      doc: "https://glasshome.app/md/widgets/widget-cli#css-private",
    },
  ]);
});

test("an unlisted name read from script is an error", () => {
  const scan = scanCss('el.style.getPropertyValue("--kb-popper-anchor-width")', "src/a/x.ts");
  expect(cssItems(scan, readable)[0]).toMatchObject({
    status: "error",
    rule: "CSS-unreadable",
    line: 1,
  });
});

test("a glass name warns, and listed names pass", () => {
  expect(
    cssItems(scanCss(".a{opacity:var(--glass-glow)}", "src/a/a.css"), readable)[0],
  ).toMatchObject({ status: "warn", rule: "CSS-glass" });
  expect(cssItems(scanCss(".a{color:var(--foreground,red)}", "a.css"), readable)).toEqual([]);
});

test("a name the widget writes is readable by it", () => {
  const glass = ".a{--glass-glow:1;opacity:var(--glass-glow)}";
  expect(cssItems(scanCss(glass, "src/a/a.css"), readable)).toEqual([]);
  expect(cssItems(scanCss(".a{--mine:1;width:var(--mine)}", "src/a/a.css"), readable)).toEqual([]);
  const style = scanCss(
    '<div style={{ "--mine": 1 }} />; el.style.setProperty("--n", "1")',
    "a.tsx",
  );
  expect(style.writes.map((ref) => ref.name).sort()).toEqual(["--mine", "--n"]);
});
