export interface UpgradeRule {
  id: string;
  kind: "mech" | "check" | "fix";
  family: "P" | "S2" | "SDK" | "C";
  title: string;
  before: string;
  after: string;
  why: string;
  example: { lang: "tsx" | "ts" | "css" | "json" | "bash"; before: string; after: string };
  names: readonly { module: string; names: readonly string[] | "*" }[];
}
