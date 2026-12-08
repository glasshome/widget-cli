import type { RuleId } from "../rules";
import type { RuleImpl } from "./engine";
import { tsconfigRule, viteRule, vitestRule } from "./config-files";
import { agentsRule, manifestRule } from "./manifest";
import {
  packageDeps,
  packageScriptsRule,
  packageSolid1,
  packageTools,
  solidTesting,
} from "./project";
import { sdkConfig } from "./sdk-config";

export const RULE_IMPLS = {
  "P-tsconfig": tsconfigRule,
  "P-vite": viteRule,
  "P-vitest": vitestRule,
  "P-pkg": packageTools,
  "P-deps": packageDeps,
  "P-deps-solid1": packageSolid1,
  "P-testing": solidTesting,
  "P-scripts": packageScriptsRule,
  "P-manifest": manifestRule,
  "P-agents": agentsRule,
  "SDK-config": sdkConfig,
} satisfies Record<RuleId, RuleImpl>;
