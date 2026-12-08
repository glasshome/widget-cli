import type { RuleId } from "../rules";
import type { RuleImpl } from "./engine";
import {
  packageDeps,
  packageScriptsRule,
  packageSolid1,
  packageTools,
  solidTesting,
} from "./project";
import { sdkConfig } from "./sdk-config";

export const RULE_IMPLS = {
  "P-pkg": packageTools,
  "P-deps": packageDeps,
  "P-deps-solid1": packageSolid1,
  "P-testing": solidTesting,
  "P-scripts": packageScriptsRule,
  "SDK-config": sdkConfig,
} satisfies Record<RuleId, RuleImpl>;
