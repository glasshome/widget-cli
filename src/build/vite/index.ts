export { createIntrospectSession, introspectOnce } from "./introspect-session";

export { type BuildWidgetsOptions, buildWidgets } from "./build";
export { catalogImportPlugin } from "./catalog-import";
export {
  createUiImportTracker,
  isDirectSyncLayerImportSource,
  isDirectUiImportSource,
  isWidgetExternal,
} from "./import-guards";
export {
  assertHookReadsDeclared,
  type Introspector,
  MAX_EXAMPLES,
  runSchemaGuard,
} from "./schema-guard";
export { dropSelfReferencingVars } from "./css-guard";
export { hostStylesUi, widgetProjectScanDirs, widgetTailwindEntry } from "./tailwind-entry";
