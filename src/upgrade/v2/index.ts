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
import {
  batchRule,
  importsStore,
  importsWeb,
  jsxType,
  storeProduce,
  storeRaw,
  storeUnwrap,
} from "./solid-imports";
import {
  contextDefaultRule,
  errorBoundaryRule,
  indexArrayRule,
  indexRule,
  mergePropsRule,
  providerRule,
  showKeyedRule,
  splitPropsRule,
  suspenseRule,
} from "./solid-flow";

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
  "S2-imports-web": importsWeb,
  "S2-imports-store": importsStore,
  "S2-store-unwrap": storeUnwrap,
  "S2-store-produce": storeProduce,
  "S2-store-raw": storeRaw,
  "S2-jsx-type": jsxType,
  "S2-batch": batchRule,
  "S2-index": indexRule,
  "S2-index-array": indexArrayRule,
  "S2-split-props": splitPropsRule,
  "S2-merge-props": mergePropsRule,
  "S2-provider": providerRule,
  "S2-context-default": contextDefaultRule,
  "S2-error-boundary": errorBoundaryRule,
  "S2-suspense": suspenseRule,
  "S2-show-keyed": showKeyedRule,
  "SDK-config": sdkConfig,
} satisfies Record<RuleId, RuleImpl>;
