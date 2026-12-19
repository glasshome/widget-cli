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
  scope?: true;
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

/** Every `useEntityCommand` call in the code the entry reaches; ts-morph loads on first use. */
export const commandCalls = (widgetDir: string): CommandCall[] => parsed(widgetDir).calls;

/** Every read of a `useHome()` field that reads a fixed entity, in the code the entry reaches. */
export const homeReads = (widgetDir: string): HomeRead[] => parsed(widgetDir).reads;

/** Every Sheet part that runs commands on handed entities, with the kinds its literals name. */
export const sheetRows = (widgetDir: string): { domains: string[] }[] => parsed(widgetDir).sheet;

/** Every kind a `useEntities({ kind })` query in the code the entry reaches names. */
export const entityQueries = (widgetDir: string): string[] => parsed(widgetDir).queries;

/** Every `useHass().callService` in the code the entry reaches. */
export const hassCalls = (widgetDir: string): { file: string; line: number }[] =>
  parsed(widgetDir).hass;

interface DeriveInput {
  schema: Record<string, unknown> | undefined;
  calls: readonly CommandCall[];
  reads: readonly (keyof typeof HOOK_READS)[];
  queried?: readonly string[];
  authored?: readonly CapabilityGrant[];
  hass?: readonly { file: string; line: number }[];
  widgetFile?: string;
  sheet?: readonly { domains: readonly string[] }[];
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

/** The domain of every entity field in the schema, those inside a list item included. */
function schemaDomains(node: unknown): string[] {
  if (node === null || typeof node !== "object") return [];
  const own = (node as { domain?: unknown }).domain;
  return [
    ...(typeof own === "string" ? [own] : []),
    ...Object.values(node).flatMap((child) => schemaDomains(child)),
  ];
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
): { grant?: CapabilityGrant; item?: ReportItem; used?: CapabilityGrant[] } {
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
  const namedGrants = control.filter((grant) => {
    const kind = kindOf(grant.domain);
    return kind !== undefined && kinds.includes(kind);
  });
  const named = namedGrants.length > 0;
  const addFix = `add a control capability for ${orWords(kinds)}.`;
  const domain = call.field === null ? undefined : domains.get(call.field);
  if (domain === undefined) {
    if (named) return { used: namedGrants };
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
    if (named) return { used: namedGrants };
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

interface Derivation {
  derived: CapabilityGrant[];
  items: ReportItem[];
}

function derivedFromCalls(
  input: DeriveInput,
  domains: ReadonlyMap<string, string>,
  authored: readonly CapabilityGrant[],
): Derivation {
  const items: ReportItem[] = [];
  const derived: CapabilityGrant[] = [];
  for (const domain of domains.values()) derived.push({ domain, access: "read" });
  for (const field of input.reads) {
    derived.push({ domain: HOOK_READS[field].split(".")[0] as string, access: "read" });
  }
  for (const domain of [...schemaDomains(input.schema?.properties), ...(input.queried ?? [])]) {
    derived.push({ domain, access: "read" });
  }
  const entityKinds = new Set(domains.values());
  for (const call of input.calls) {
    if (call.scope && entityKinds.size > 1) {
      items.push(
        commandItem(
          call,
          `This sheet's scope holds the first entity setting (${call.field}), and the settings hold ${[...entityKinds].join(", ")} entities.`,
          "Target the entity setting you mean with useEntity(() => props.config.<field>).",
        ),
      );
    }
    const { grant, item, used } = judge(call, domains, authored);
    if (used) derived.push(...used);
    if (grant) derived.push(grant);
    if (item) items.push(item);
  }
  return { derived, items };
}

function hassItems(
  sites: readonly { file: string; line: number }[],
  authored: readonly CapabilityGrant[],
): ReportItem[] {
  if (authored.some((grant) => grant.access === "control")) return [];
  return sites.map((place) =>
    finding(
      "CAP-hass-grant",
      place,
      "useHass().callService runs with no control capability, so the host refuses it.",
    ),
  );
}

function keptGrants(
  derived: readonly CapabilityGrant[],
  authored: readonly CapabilityGrant[],
): CapabilityGrant[] {
  const standsIn = (grant: CapabilityGrant) =>
    authored.some((a) => a.domain === grant.domain && a.access === grant.access && narrows(a));
  const wideControl = (domain: string) =>
    [...authored, ...derived.filter((grant) => !standsIn(grant))].some(
      (grant) => grant.domain === domain && grant.access === "control" && !narrows(grant),
    );
  return derived.filter(
    (grant) =>
      !standsIn(grant) &&
      !(grant.access === "read" && !narrows(grant) && wideControl(grant.domain)),
  );
}

function unusedGrantItems(
  input: DeriveInput,
  authored: readonly CapabilityGrant[],
  derived: readonly CapabilityGrant[],
  sheetKinds: ReadonlySet<string>,
): ReportItem[] {
  return authored
    .filter((held) => held.access === "control")
    .filter(
      (grant) =>
        !sheetKinds.has(grant.domain) &&
        !derived.some(
          (use) =>
            use.domain === grant.domain &&
            (use.access === grant.access || use.access === "control"),
        ),
    )
    .map((grant) =>
      finding(
        "CAP-unused-grant",
        { file: input.widgetFile ?? "src" },
        `The ${grant.domain} ${grant.access} grant is not used by any setting or command in this widget.`,
      ),
    );
}

/** The grants a widget's code needs; an authored grant that narrows a pair stands in for the derived one. */
export function deriveCapabilities(input: DeriveInput): {
  capabilities: CapabilityGrant[];
  items: ReportItem[];
} {
  const authored = input.authored ?? [];
  const { derived, items } = derivedFromCalls(input, fieldDomains(input.schema), authored);
  const sheetRows = input.sheet ?? [];
  const sheetKinds = new Set(sheetRows.flatMap((row) => row.domains));
  const hass = input.hass ?? [];
  const unreadable = items.length > 0 || sheetRows.some((row) => row.domains.length === 0);
  items.push(...hassItems(hass, authored));
  if (!unreadable && hass.length === 0) {
    items.push(...unusedGrantItems(input, authored, derived, sheetKinds));
  }
  const capabilities: CapabilityGrant[] = [];
  for (const grant of [...authored, ...keptGrants(derived, authored)]) {
    if (!capabilities.some((held) => sameGrant(held, grant))) capabilities.push(grant);
  }
  return { capabilities: capabilities.sort(order), items };
}
