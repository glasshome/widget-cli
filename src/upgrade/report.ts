import type { CommandResult, ReportItem } from "../cli/report";
import { ruleDoc, UPGRADE_RULES } from "./rules";
import type { RuleHit } from "./v2/engine";
import type { UpgradeResult } from "./run";

const STATUS_WIDTH = 7;
const DONE_LINE_WIDTH = 41;
const COUNT_WIDTH = 3;

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

function countLine(status: string, count: number, text: string): string {
  return `${status.padEnd(STATUS_WIDTH)}${String(count).padStart(COUNT_WIDTH)} ${text}`;
}

export function formatUpgradeHead(result: UpgradeResult): string[] {
  if (result.refusal) return [];
  const { summary } = result;
  if (summary.already) return ["Already on SDK 2: nothing to rewrite."];
  const lines = [
    `SDK 2 migration: ${summary.widgets} ${plural(summary.widgets, "widget", "widgets")}, ${summary.files} ${plural(summary.files, "file", "files")}`,
    "",
  ];
  if (summary.done > 0) {
    const text = `${plural(summary.done, "rewrite", "rewrites")} in ${summary.rewritten} ${plural(summary.rewritten, "file", "files")}`;
    lines.push(`${countLine("done", summary.done, text).padEnd(DONE_LINE_WIDTH)}review: git diff`);
  }
  if (summary.check > 0) lines.push(countLine("check", summary.check, "rewritten, read each line"));
  if (summary.fix > 0) lines.push(countLine("fix", summary.fix, "not rewritten"));
  lines.push("");
  return lines;
}

export function formatUpgradeTail(result: UpgradeResult): string[] {
  if (result.refusal) return [];
  const { summary, build } = result;
  if (!("ok" in build)) {
    const diff = result.diff?.trimEnd().split("\n") ?? [];
    return [...diff, "", "build  not run  (--dry)", "next   bun widget upgrade"];
  }
  const built = build.ok
    ? `build  ok  (bun widget build, ${build.widgets} ${plural(build.widgets, "widget", "widgets")})`
    : `build  failed  (${build.errors} ${plural(build.errors, "error", "errors")}, listed as fix)`;
  const lines = ["", built];
  if (summary.already && build.ok) return lines;
  const open = summary.check > 0 || summary.fix > 0 || !build.ok;
  lines.push(
    open
      ? "next   fix each line above, then run bun widget upgrade again"
      : "next   bun widget publish --name <widget> --bump major",
  );
  return lines;
}

const RULE_TITLES: ReadonlyMap<string, string> = new Map(
  UPGRADE_RULES.map((rule) => [rule.id, rule.title]),
);

const MISSING_EXPORT =
  /^TS(?:2305|2724): Module '"([^"]+)"' has no exported member(?: named)? '(\w+)'/;

function namedImports(items: readonly ReportItem[]): ReadonlyMap<string, ReadonlySet<string>> {
  const named = new Map<string, Set<string>>();
  for (const item of items) {
    if (item.status !== "fix") continue;
    const rule = UPGRADE_RULES.find((r) => r.id === item.rule);
    const key = (module: string) => `${item.file}\0${module}`;
    for (const entry of rule?.names ?? []) {
      const names = named.get(key(entry.module)) ?? new Set<string>();
      for (const name of entry.names === "*" ? [] : entry.names) names.add(name);
      named.set(key(entry.module), names);
    }
  }
  return named;
}

const MISSING_PART = /^TS2339: Property '(\w+)' does not exist on type 'WidgetComponent'/;
const PART_RULES: Readonly<Record<string, string>> = { Content: "C-content", Stepper: "C-stepper" };

function namesMissingPart(item: ReportItem, items: readonly ReportItem[]): boolean {
  const rule = PART_RULES[MISSING_PART.exec(item.message)?.[1] ?? ""];
  return (
    rule !== undefined &&
    items.some((o) => o.status === "fix" && o.rule === rule && o.file === item.file)
  );
}

function namesMissingImport(
  item: ReportItem,
  named: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const match = MISSING_EXPORT.exec(item.message);
  return match !== null && named.get(`${item.file}\0${match[1]}`)?.has(match[2] ?? "") === true;
}

export function toItems(hits: RuleHit[], build: CommandResult): ReportItem[] {
  const items: ReportItem[] = [];
  for (const hit of hits) {
    if (hit.status === "done") continue;
    items.push({
      status: hit.status,
      file: hit.file,
      line: hit.line,
      rule: hit.rule,
      message: hit.message ?? RULE_TITLES.get(hit.rule) ?? hit.rule,
      ...(hit.fix !== undefined && { fix: hit.fix }),
      doc: ruleDoc(hit.rule),
    });
  }
  const listed = new Set(
    items.filter((item) => item.status === "fix").map((item) => `${item.file}:${item.line}`),
  );
  const named = namedImports(items);
  for (const item of build.items) {
    if (
      listed.has(`${item.file}:${item.line}`) ||
      namesMissingImport(item, named) ||
      namesMissingPart(item, items)
    )
      continue;
    if (item.status === "error") items.push({ ...item, status: "fix" });
    else if (item.status === "warn") items.push({ ...item, status: "check" });
    else items.push(item);
  }
  return items;
}
