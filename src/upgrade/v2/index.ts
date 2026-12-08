import type { RuleId } from "../rules";
import type { RuleImpl } from "./engine";
import { sdkConfig } from "./sdk-config";

export const RULE_IMPLS = {
  "SDK-config": sdkConfig,
} satisfies Record<RuleId, RuleImpl>;
