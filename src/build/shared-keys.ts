import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { widgetSourceFiles } from "../utils/lint-source";

const TEMPLATE_HEAD = /`([^`$\\\s]+)\$\{/g;
const JOINED_HEAD = /(["'])([^"'\\\s]+)\1\s*\+/g;
const TEST_FILE = /\.test\.tsx?$/;

/** Which shared catalog keys a widget's code names: a key quoted whole, or the head of a key it builds. */
export function sharedKeyFilter(
  cwd: string,
  widget: string,
  sharedFiles: readonly string[],
): (key: string) => boolean {
  const paths = [
    ...widgetSourceFiles(cwd, widget),
    ...sharedFiles.map((file) => resolve(cwd, "src", file)),
  ].filter((path) => /\.tsx?$/.test(path) && !TEST_FILE.test(path));
  const texts = paths.map((path) => readFileSync(path, "utf8"));
  const heads = new Set<string>();
  for (const text of texts) {
    for (const [, head] of text.matchAll(TEMPLATE_HEAD)) if (head) heads.add(head);
    for (const [, , head] of text.matchAll(JOINED_HEAD)) if (head) heads.add(head);
  }
  const quoted = (key: string) =>
    texts.some((t) => t.includes(`"${key}"`) || t.includes(`'${key}'`) || t.includes(`\`${key}\``));
  return (key) => quoted(key) || [...heads].some((head) => key.startsWith(head));
}
