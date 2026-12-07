import type { ItemStatus, ReportItem } from "../cli/report";

const DOCS = "https://glasshome.app/md/widgets/widget-cli";

interface BuildRule {
  status: ItemStatus;
  message: string;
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
  "CHECK-name": {
    status: "error",
    message: "The widget's name is blank, holds control characters or mixes scripts.",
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
  message: string,
): ReportItem {
  return {
    status: BUILD_RULES[rule].status,
    file: place.file,
    ...(place.line !== undefined && { line: place.line }),
    rule,
    message,
    doc: BUILD_RULES[rule].doc,
  };
}
