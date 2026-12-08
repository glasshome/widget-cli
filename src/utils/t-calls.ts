import type { parseTCalls, TCall } from "./t-calls-parse";

/** ts-morph loads on the first file that imports the SDK; every other run never pays for it. */
export function findTCalls(fileName: string, text: string): TCall[] {
  if (!text.includes("@glasshome/widget-sdk")) return [];
  const parse = (require("./t-calls-parse") as { parseTCalls: typeof parseTCalls }).parseTCalls;
  return parse(fileName, text);
}
