import type { ItemStatus, ReportItem } from "../cli/report";

const DOCS = "https://glasshome.app/md/widgets/widget-cli";

interface BuildRule {
  status: ItemStatus;
  message: string;
  fix?: string;
  doc: string;
}

const RULES = {
  "CHECK-types": {
    status: "error",
    message: "The compiler finds a type error in the project.",
  },
  "CHECK-manifest": {
    status: "error",
    message:
      "The built manifest is not one the Hub publishes: a field past its cap, an unknown key or sizes out of order.",
  },
  "CHECK-catalog": {
    status: "error",
    message:
      "A locale catalog does not parse, names a language GlassHome does not ship, or sets a reserved key it may not.",
  },
  "CHECK-catalog-key": {
    status: "warn",
    message: "A translation carries a key that the widget's locales/en.json does not have.",
  },
  "CHECK-reserved-english": {
    status: "warn",
    message:
      "A manifest text stays English in every language: translations carry plain text only, without {, <, tabs or past the length limit.",
  },
  "CHECK-t-key": {
    status: "error",
    message: "A t() key is not in the widget's locales/en.json.",
  },
  "CHECK-key-clash": {
    status: "error",
    message: "A key is in the widget's catalog and in the catalog of a shared folder it imports.",
    fix: "Keep the key in one catalog.",
  },
  "CHECK-shared-manifest": {
    status: "error",
    message: "A shared folder's catalog sets a manifest. key; only a widget's own catalog may.",
    fix: "Move the key to the widget's own locales/en.json.",
  },
  "CHECK-name": {
    status: "error",
    message: "The widget's name is blank, holds control characters or mixes scripts.",
  },
  "CHECK-example-id": {
    status: "error",
    message: "An example names an entity the demo home does not have.",
    fix: "Use an id from the demo home.",
  },
  "CHECK-example-state": {
    status: "error",
    message: "An example sets a device to a state the demo home cannot rest it in.",
    fix: "Use a state word the device takes.",
  },
  "CAP-command-kind": {
    status: "warn",
    message:
      "A command call grants nothing: its target or word is not one the build can match to a kind.",
    fix: "Target a field.entity setting, or add a control capability for the command's kinds.",
  },
  "CAP-unused-grant": {
    status: "warn",
    message: "A control capability no setting or command of the widget uses.",
    fix: "Remove the grant, or use it from a field.entity setting.",
  },
  "CAP-hass-grant": {
    status: "warn",
    message: "useHass().callService runs with no control capability, so the host refuses it.",
    fix: 'Add a control capability for the domain you call, such as { domain: "script", access: "control" }.',
  },
  "CSS-private": {
    status: "error",
    message: "A name starting --_ is private to @glasshome/ui.",
    fix: "Read a public name: --material-* or --widget-*.",
  },
  "CSS-unreadable": {
    status: "error",
    message: "A CSS custom property the host does not give a widget reads empty.",
    fix: "Read a name from the widget CSS list, or write the property yourself first.",
  },
  "CSS-glass": {
    status: "warn",
    message: "A --glass-* property belongs to the host's glass and may change.",
    fix: "Read a --material-* name instead.",
  },
  "LINT-zod-import": {
    status: "warn",
    message: "zod bundled into a widget adds about 290 KB to every realm it loads in.",
    fix: "Use field.* for settings and an accept function for useWidget().state.",
  },
  "LINT-raw-storage": {
    status: "warn",
    message:
      "localStorage and sessionStorage are in memory and empty after every reload; keep what must last with useWidget().state(key, fallback).",
  },
  "LINT-icon-import": {
    status: "warn",
    message: "iconify-icon is deprecated and leaves the host with SDK 1.",
    fix: 'Use <Icon icon="prefix:name" /> from "@glasshome/widget-sdk".',
  },
  "LINT-ui-import": {
    status: "warn",
    message: "A direct @glasshome/ui import drifts ungated across Hub auto-updates.",
    fix: 'Import the same export from "@glasshome/widget-sdk".',
  },
  "LINT-locale-string": {
    status: "warn",
    message: "toLocaleString() and toLocaleUpperCase() with no locale use the browser's language.",
    fix: "Format through useTranslation().formatNumber.",
  },
  "LINT-locale-intl": {
    status: "warn",
    message: "An Intl formatter with no locale uses the browser's language.",
    fix: "Format through useTranslation().formatNumber or formatDate.",
  },
  "LINT-locale-compare": {
    status: "warn",
    message: "localeCompare() with no locale sorts in the browser's language.",
    fix: "Pass the member's locale from useTranslation().",
  },
  "LINT-format-parse": {
    status: "warn",
    message: "A formatted number is text for people and loses its value as data.",
    fix: "Keep the raw value and send that to the service call.",
  },
} as const satisfies Record<string, Omit<BuildRule, "doc">>;

export type BuildRuleId = keyof typeof RULES;

const docOf = (id: BuildRuleId): string => `${DOCS}#${id.toLowerCase()}`;

export const BUILD_RULES = Object.fromEntries(
  Object.entries(RULES).map(([id, rule]) => [id, { ...rule, doc: docOf(id as BuildRuleId) }]),
) as Record<BuildRuleId, BuildRule>;

export function finding(
  rule: BuildRuleId,
  place: { file: string; line?: number },
  message: string = BUILD_RULES[rule].message,
  fix: string | undefined = BUILD_RULES[rule].fix,
): ReportItem {
  return {
    status: BUILD_RULES[rule].status,
    file: place.file,
    ...(place.line !== undefined && { line: place.line }),
    rule,
    message,
    ...(fix !== undefined && { fix }),
    doc: BUILD_RULES[rule].doc,
  };
}
