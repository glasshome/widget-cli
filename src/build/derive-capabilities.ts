import {
  COMMANDS,
  isKind,
  KIND_ALIASES,
  type CapabilityGrant,
  type Kind,
} from "@glasshome/widget-contract";
import type { ReportItem } from "../cli/report";
import type { parseCapabilityCalls } from "./capability-calls";
import { finding } from "./rules";
import { HOOK_READS } from "./vite/schema-guard";

export interface CommandCall {
  field: string | null;
  command: string | null;
  file: string;
  line: number;
}

export interface HomeRead {
  field: keyof typeof HOOK_READS;
  file: string;
  line: number;
}

type Parsed = ReturnType<typeof parseCapabilityCalls>;

const parsed = (widgetDir: string): Parsed =>
  (
    require("./capability-calls") as { parseCapabilityCalls: typeof parseCapabilityCalls }
  ).parseCapabilityCalls(widgetDir);

/** Every `useEntityCommand` call in the widget's import closure; ts-morph loads on first use. */
export const commandCalls = (widgetDir: string): CommandCall[] => parsed(widgetDir).calls;

/** Every read of a `useHome()` field that reads a fixed entity, in the widget's import closure. */
export const homeReads = (widgetDir: string): HomeRead[] => parsed(widgetDir).reads;

interface DeriveInput {
  schema: Record<string, unknown> | undefined;
  calls: readonly CommandCall[];
  reads: readonly (keyof typeof HOOK_READS)[];
  authored?: readonly CapabilityGrant[];
}

const kindOf = (domain: string): Kind | undefined =>
  isKind(domain) ? domain : KIND_ALIASES[domain];

const narrows = (grant: CapabilityGrant) =>
  grant.services !== undefined || grant.entities !== undefined;

const sameGrant = (a: CapabilityGrant, b: CapabilityGrant) =>
  JSON.stringify([a.domain, a.access, a.services, a.entities]) ===
  JSON.stringify([b.domain, b.access, b.services, b.entities]);

function fieldDomains(schema: DeriveInput["schema"]): Map<string, string> {
  const found = new Map<string, string>();
  for (const [key, node] of Object.entries((schema?.properties ?? {}) as Record<string, unknown>)) {
    const domain = (node as { domain?: unknown } | null)?.domain;
    if (typeof domain === "string") found.set(key, domain);
  }
  return found;
}

const orWords = (words: readonly string[]) => words.join(" or ");

function commandItem(call: CommandCall, message: string, fix: string): ReportItem {
  return finding("CAP-command-kind", { file: call.file, line: call.line }, message, fix);
}

/** The grant one call needs, or the warning that it gets none; an authored narrowing is kept. */
function judge(
  call: CommandCall,
  domains: ReadonlyMap<string, string>,
  authored: readonly CapabilityGrant[],
): { grant?: CapabilityGrant; item?: ReportItem } {
  const row =
    call.command !== null && Object.hasOwn(COMMANDS, call.command)
      ? COMMANDS[call.command as keyof typeof COMMANDS]
      : null;
  if (!row) {
    return {
      item: commandItem(
        call,
        "This call names no command word the build can read, so it grants it nothing.",
        "Pass the command as a string literal, or add the control capability by hand.",
      ),
    };
  }
  const kinds: readonly Kind[] = row.kinds;
  const control = authored.filter((grant) => grant.access === "control");
  const named = control.some((grant) => {
    const kind = kindOf(grant.domain);
    return kind !== undefined && kinds.includes(kind);
  });
  const addFix = `add a control capability for ${orWords(kinds)}.`;
  const domain = call.field === null ? undefined : domains.get(call.field);
  if (domain === undefined) {
    if (named) return {};
    return {
      item: commandItem(
        call,
        `This ${call.command} command targets no entity setting, so the build grants it nothing.`,
        `Target a field.entity setting, or ${addFix}`,
      ),
    };
  }
  const kind = kindOf(domain);
  if (kind === undefined || !kinds.includes(kind)) {
    if (named) return {};
    return {
      item: commandItem(
        call,
        `This ${call.command} command does not run on ${domain} entities, so the build grants it nothing.`,
        `Use a command ${domain} takes, or ${addFix}`,
      ),
    };
  }
  const held = control.filter((grant) => grant.domain === domain);
  const listed = held.filter((grant) => grant.services !== undefined);
  const allowed = held.some(
    (grant) => grant.services === undefined || grant.services.includes(call.command as string),
  );
  if (held.length > 0 && listed.length > 0 && !allowed) {
    const words = [...new Set(listed.flatMap((grant) => grant.services ?? []))];
    return {
      item: commandItem(
        call,
        `${call.command} is outside this widget's ${domain} control grant (${words.join(", ")}).`,
        `Add ${call.command} to the grant's services, or drop the services list.`,
      ),
    };
  }
  return { grant: { domain, access: "control" } };
}

const order = (a: CapabilityGrant, b: CapabilityGrant) =>
  a.domain < b.domain
    ? -1
    : a.domain > b.domain
      ? 1
      : a.access < b.access
        ? -1
        : a.access > b.access
          ? 1
          : 0;

/** The grants a widget's code needs; an authored grant that narrows a pair stands in for the derived one. */
export function deriveCapabilities(input: DeriveInput): {
  capabilities: CapabilityGrant[];
  items: ReportItem[];
} {
  const authored = input.authored ?? [];
  const domains = fieldDomains(input.schema);
  const items: ReportItem[] = [];
  const derived: CapabilityGrant[] = [];
  for (const domain of domains.values()) derived.push({ domain, access: "read" });
  for (const field of input.reads) {
    derived.push({ domain: HOOK_READS[field].split(".")[0] as string, access: "read" });
  }
  for (const call of input.calls) {
    const { grant, item } = judge(call, domains, authored);
    if (grant) derived.push(grant);
    if (item) items.push(item);
  }
  const standsIn = (grant: CapabilityGrant) =>
    authored.some((a) => a.domain === grant.domain && a.access === grant.access && narrows(a));
  const capabilities: CapabilityGrant[] = [];
  for (const grant of [...authored, ...derived.filter((grant) => !standsIn(grant))]) {
    if (!capabilities.some((held) => sameGrant(held, grant))) capabilities.push(grant);
  }
  return { capabilities: capabilities.sort(order), items };
}
