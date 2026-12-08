import type { CliRefusal } from "./codes";

export type ItemStatus = "error" | "warn" | "check" | "fix";

export interface ReportItem {
  status: ItemStatus;
  file: string;
  line?: number;
  rule: string;
  message: string;
  fix?: string;
  doc?: string;
}

export interface CommandResult {
  refusal?: CliRefusal;
  items: ReportItem[];
}

const STATUS_WIDTH = 7;
const INDENT = " ".repeat(STATUS_WIDTH);

function block(status: string, head: string, lines: (string | undefined)[]): string {
  const rest = lines.filter((line): line is string => line !== undefined);
  return [`${status.padEnd(STATUS_WIDTH)}${head}`, ...rest.map((line) => `${INDENT}${line}`)].join(
    "\n",
  );
}

export function formatItem(item: ReportItem): string {
  const place = item.line === undefined ? item.file : `${item.file}:${item.line}`;
  return block(item.status, `${place}  ${item.rule}`, [item.message, item.fix, item.doc]);
}

export function formatRefusal(refusal: CliRefusal): string {
  return block("error", `${refusal.code}  ${refusal.message}`, [refusal.next]);
}

export function exitCode(result: CommandResult): 0 | 1 | 2 {
  if (result.refusal || result.items.some((item) => item.status === "error")) return 1;
  return result.items.some((item) => item.status === "check" || item.status === "fix") ? 2 : 0;
}

export function printResult(result: CommandResult): void {
  if (result.refusal) console.error(formatRefusal(result.refusal));
  for (const item of result.items) console.log(formatItem(item));
}

export interface FinishOptions {
  json?: boolean;
  head?: string[];
  tail?: string[];
}

export function finish(result: CommandResult, options: FinishOptions): never {
  if (options.json) console.log(JSON.stringify(result));
  else {
    for (const line of options.head ?? []) console.log(line);
    printResult(result);
    for (const line of options.tail ?? []) console.log(line);
  }
  process.exit(exitCode(result));
}
