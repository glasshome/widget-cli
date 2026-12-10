import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureRun } from "../../../test-fixtures/run-copy";
import { type RuleId, UPGRADE_RULES } from "../rules";
import { runRules } from "./engine";
import { SDK2_NAMES } from "./sdk";

const FIXTURES = join(import.meta.dir, "fixtures");
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

async function rewrite(id: RuleId, files: Record<string, string> | string) {
  const dir = mkdtempSync(join(tmpdir(), "sdk-rules-"));
  dirs.push(dir);
  const tree = typeof files === "string" ? { "src/w/index.tsx": files } : files;
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const run = await runRules(dir, { only: [id] });
  const read = (path: string) => readFileSync(join(dir, path), "utf8");
  return {
    read,
    text: read("src/w/index.tsx"),
    hits: run.hits.map(({ status, line }) => `${status}:${line}`),
  };
}

test("SDK2_NAMES holds the 16 runtime names of the SDK 2 entry", () => {
  expect([...SDK2_NAMES].sort()).toEqual(
    [
      "Icon",
      "Sheet",
      "Widget",
      "defineWidget",
      "field",
      "imageSrc",
      "useCalendarEvents",
      "useEntities",
      "useEntity",
      "useEntityCommand",
      "useForecast",
      "useHistory",
      "useHome",
      "useTranslation",
      "useWidget",
      "useWidgetGestures",
    ].sort(),
  );
});

const lines = (...rows: string[]) => `${rows.join("\n")}\n`;

test("SDK-spline leaves a monotone-cubic-path file that is already there", async () => {
  const own = "export const monotoneCubicPath = () => 'mine';\n";
  const { read, text } = await rewrite("SDK-spline", {
    "src/w/index.tsx": lines(
      'import { monotoneCubicPath } from "@glasshome/widget-sdk";',
      "export const d = monotoneCubicPath([]);",
    ),
    "src/w/monotone-cubic-path.ts": own,
  });
  expect(text).toContain('from "./monotone-cubic-path"');
  expect(read("src/w/monotone-cubic-path.ts")).toBe(own);
});

test("SDK-spline keeps the alias and writes one copy per directory", async () => {
  const { read, text } = await rewrite("SDK-spline", {
    "src/w/index.tsx": lines(
      'import { monotoneCubicPath as spline } from "@glasshome/widget-sdk";',
      "export const d = spline([]);",
    ),
    "src/w/other.tsx": lines(
      'import { monotoneCubicPath } from "@glasshome/widget-sdk";',
      "export const e = monotoneCubicPath([]);",
    ),
  });
  expect(text).toContain('import { monotoneCubicPath as spline } from "./monotone-cubic-path";');
  expect(read("src/w/monotone-cubic-path.ts")).toContain("export function monotoneCubicPath");
});

test("SDK-dims leaves dimensions on anything but a widget context", async () => {
  const source = lines(
    'import { useWidgetContext } from "@glasshome/widget-sdk";',
    "export function W(props) {",
    "  const ctx = useWidgetContext();",
    "  return <b>{props.box.dimensions()}{ctx.dimensions().width}</b>;",
    "}",
  );
  const { text } = await rewrite("SDK-dims", source);
  expect(text).toContain("props.box.dimensions()");
  expect(text).toContain("ctx.size().width");
});

test("SDK-withheld names each withheld import with its reason", async () => {
  const { hits } = await rewrite(
    "SDK-withheld",
    lines('import { useHead, Portal } from "@solidjs/web";', "export const a = [useHead, Portal];"),
  );
  expect(hits).toEqual(["fix:1"]);
});

test("SDK-ui-import moves a type the SDK serves and lists what stays", async () => {
  const { text, hits } = await rewrite(
    "SDK-ui-import",
    lines(
      'import { type EntityView } from "@glasshome/ui/solid";',
      'import { Slider } from "@glasshome/ui";',
      "export const a = [Slider];",
      "export type A = EntityView;",
    ),
  );
  expect(text).toContain('import { type EntityView } from "@glasshome/widget-sdk";');
  expect(hits).toContain("fix:2");
});

test("SDK-sync-import leaves a name another rule owns without listing it", async () => {
  const { text, hits } = await rewrite(
    "SDK-sync-import",
    lines(
      'import { state, useEntity } from "@glasshome/sync-layer/solid";',
      "export const a = [state, useEntity];",
    ),
  );
  expect(text).toContain('import { state } from "@glasshome/sync-layer/solid";');
  expect(hits).toEqual(["done:2"]);
});

const RANK = { done: 0, check: 1, fix: 2 } as const;
const KIND_RANK = { mech: 0, check: 1, fix: 2 } as const;

for (const rule of UPGRADE_RULES.filter((r) => r.family === "SDK")) {
  test(`${rule.id} emits exactly the status its kind ${rule.kind} names`, async () => {
    const run = await runRules(fixtureRun(join(FIXTURES, rule.id, "before")), { only: [rule.id] });
    const top = Math.max(-1, ...run.hits.map((h) => RANK[h.status]));
    expect(top).toBe(KIND_RANK[rule.kind]);
  });
}
