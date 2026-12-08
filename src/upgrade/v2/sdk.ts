import { dirname, join, relative, sep } from "node:path";
import { WIDGET_SURFACE_V2 } from "@glasshome/widget-contract/widget-surface";
import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import { isTestFile } from "./ast";
import type { RuleImpl } from "./engine";
import names from "./sdk2-names.json";
import { SPLINE_SOURCE } from "./spline-source";
import {
  DATA_MODULES,
  Hoister,
  importedCalls,
  SDK,
  SYNC,
  SYNC_SOLID,
  translation,
  UI_MODULES,
} from "./sdk-kit";
import { type Plan, renameTags, rewriteFile } from "./solid-edit";
import { doneAt, moveNames } from "./solid-imports";
import { addNamed, findSpecifier, flushHits, type Pending, ruleWhy } from "./solid-kit";

export const SDK2_NAMES: ReadonlySet<string> = new Set(names.runtime);
const SDK2_TYPES: ReadonlySet<string> = new Set(names.types);
const served = (name: string): boolean => SDK2_NAMES.has(name) || SDK2_TYPES.has(name);

export const sdkLocale: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "SDK-locale", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const why = ruleWhy("SDK-locale");
      for (const call of importedCalls(file, DATA_MODULES, "useLocale")) {
        const parent = call.getParent();
        const direct =
          Node.isVariableDeclaration(parent) &&
          parent.getInitializer() === call &&
          Node.isIdentifier(parent.getNameNode());
        if (direct) {
          const hook = imports.local("useTranslation", [SDK], SDK);
          if (hook === undefined) continue;
          const bound = parent.getName();
          plan.edits.push({
            start: parent.getStart(),
            end: parent.getEnd(),
            text: `{ ${bound === "locale" ? "locale" : `locale: ${bound}`} } = ${hook}()`,
            status: "check",
            message: why,
          });
          continue;
        }
        const bound = hoister.bind(call, translation("locale"));
        if (bound === undefined) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: bound,
          status: "check",
          message: why,
        });
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune(DATA_MODULES, "useLocale");
      return plan;
    });
  },
};

function contextNames(file: SourceFile): Set<string> {
  const bound = new Set<string>();
  for (const call of importedCalls(file, [SDK], "useWidgetContext")) {
    const decl = call.getParent();
    if (Node.isVariableDeclaration(decl) && Node.isIdentifier(decl.getNameNode())) {
      bound.add(decl.getName());
    }
  }
  return bound;
}

function dimensionReads(file: SourceFile, bound: ReadonlySet<string>, hooks: ReadonlySet<Node>) {
  return file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).flatMap((access) => {
    const receiver = access.getExpression();
    const isContext =
      (Node.isIdentifier(receiver) && bound.has(receiver.getText())) ||
      (Node.isCallExpression(receiver) && hooks.has(receiver));
    const name = access.getNameNode();
    if (!isContext || name.getText() !== "dimensions") return [];
    return [{ start: name.getStart(), end: name.getEnd(), text: "size", status: "done" as const }];
  });
}

function dimensionBindings(hooks: ReadonlySet<Node>) {
  return [...hooks].flatMap((call) => {
    const decl = call.getParent();
    const pattern = Node.isVariableDeclaration(decl) ? decl.getNameNode() : undefined;
    if (!pattern || !Node.isObjectBindingPattern(pattern)) return [];
    return pattern.getElements().flatMap((element) => {
      const key = element.getPropertyNameNode()?.getText() ?? element.getName();
      if (key !== "dimensions") return [];
      const local = element.getName();
      return [
        {
          start: element.getStart(),
          end: element.getEnd(),
          text: local === "dimensions" ? "size: dimensions" : `size: ${local}`,
          status: "done" as const,
        },
      ];
    });
  });
}

export const sdkDims: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "SDK-dims", () => {
      const hooks = new Set<Node>(importedCalls(file, [SDK], "useWidgetContext"));
      const edits = [
        ...dimensionReads(file, contextNames(file), hooks),
        ...dimensionBindings(hooks),
      ];
      return { edits, held: [] } satisfies Plan;
    });
  },
};

const CAMERA_NAMES = [
  "getStream",
  "startWebRtcSession",
  "getWebRtcClientConfig",
  "sendWebRtcCandidate",
];

export const sdkCamera: RuleImpl = {
  source(file, ctx) {
    const pending: Pending[] = [];
    for (const name of CAMERA_NAMES) {
      const node = findSpecifier(file, SDK, name);
      if (node) pending.push({ node, status: "fix", message: ruleWhy("SDK-camera") });
    }
    return flushHits(ctx, file, "SDK-camera", pending);
  },
};

const UI_OWNERS: Readonly<Record<string, string>> = {
  Badge: "C-chip",
  CountPill: "C-chip",
  Progress: "C-meter",
  Slider: "C-control",
  Switch: "C-control",
  ColorSlider: "C-control",
  Input: "C-input",
  Label: "C-label",
  Carousel: "C-slides",
  CarouselContent: "C-slides",
  CarouselDots: "C-slides",
  CarouselItem: "C-slides",
  CarouselNext: "C-ui-doors",
  CarouselPrevious: "C-ui-doors",
  Button: "C-action",
  ButtonGroup: "C-action",
  Toggle: "C-action",
  ToggleGroup: "C-choice",
  ToggleGroupItem: "C-choice",
  Select: "C-choice",
  SelectContent: "C-choice",
  SelectItem: "C-choice",
  SelectTrigger: "C-choice",
  SelectValue: "C-choice",
  Tabs: "C-choice",
  TabsContent: "C-choice",
  TabsList: "C-choice",
  TabsTrigger: "C-choice",
  SchemaForm: "C-schema-form",
  ColorDisc: "C-color-value",
  ColorWheel: "C-color-value",
  SwatchPicker: "C-color-value",
  parseColor: "C-color-value",
  ResponsiveDialog: "C-own-dialog",
  ResponsiveDialogBody: "C-own-dialog",
  ResponsiveDialogContent: "C-own-dialog",
  ResponsiveDialogDescription: "C-own-dialog",
  ResponsiveDialogFooter: "C-own-dialog",
  ResponsiveDialogHeader: "C-own-dialog",
  ResponsiveDialogTitle: "C-own-dialog",
  ResponsiveDialogClose: "C-ui-doors",
  PanelSection: "C-sheet-parts",
  PanelRow: "C-sheet-parts",
  PanelRows: "C-section-rows",
  PanelFacts: "C-sheet-parts",
  PanelEntityRow: "C-section-rows",
  SectionIcon: "C-ui-doors",
  SectionTitle: "C-ui-doors",
};

function moveToSdk(file: SourceFile, modules: readonly string[]) {
  return modules.flatMap((module) =>
    moveNames(file, module, (name) => (served(name) ? SDK : undefined)),
  );
}

function leftover(file: SourceFile, modules: readonly string[]): Pending[] {
  return modules
    .flatMap((module) =>
      file
        .getImportDeclarations()
        .filter((d) => d.getModuleSpecifierValue() === module)
        .flatMap((d) => d.getNamedImports()),
    )
    .map((node) => ({ node, status: "fix" as const, message: "" }));
}

export const sdkUiImport: RuleImpl = {
  source(file, ctx) {
    const moved = moveToSdk(file, UI_MODULES);
    const pending: Pending[] = doneAt(file, moved);
    const held = isTestFile(ctx, file) ? [] : leftover(file, UI_MODULES);
    for (const entry of held) {
      const name =
        entry.node
          .getText()
          .split(/\s+as\s+/)[0]
          ?.replace(/^type\s+/, "") ?? "";
      const owner = UI_OWNERS[name];
      pending.push({
        ...entry,
        message: owner
          ? `${name} has no SDK 2 import. ${owner} says what replaces it.`
          : `${name} has no SDK 2 import. A widget imports nothing from @glasshome/ui.`,
      });
    }
    return flushHits(ctx, file, "SDK-ui-import", pending);
  },
};

const SYNC_OWNED: ReadonlySet<string> = new Set([
  "state",
  "useStore",
  "byDomain",
  "hassMediaUrl",
  "trackEntityHistory",
  "untrackEntityHistory",
  "useEntityHistory",
  "useEntityStatistics",
  "getForecasts",
  "useHassConfig",
  "useCurrency",
  "useUnitSystem",
  "useTemperatureUnit",
  "useConnection",
  "useDaylight",
  "useArea",
  "useAreas",
  "zonedTime",
  "mediaUrl",
  "useService",
  "useTurnOn",
  "useTurnOff",
  "useToggle",
  "useCamera",
  "useWidgetEntityGroup",
]);

export const sdkSyncImport: RuleImpl = {
  source(file, ctx) {
    const modules = [SYNC, SYNC_SOLID];
    const moved = moveToSdk(file, modules);
    const pending: Pending[] = doneAt(file, moved);
    for (const entry of leftover(file, modules)) {
      const name =
        entry.node
          .getText()
          .split(/\s+as\s+/)[0]
          ?.replace(/^type\s+/, "") ?? "";
      if (SYNC_OWNED.has(name)) continue;
      pending.push({
        ...entry,
        message: `${name} is not served to a widget in SDK 2. A widget imports nothing from @glasshome/sync-layer.`,
      });
    }
    return flushHits(ctx, file, "SDK-sync-import", pending);
  },
};

export const sdkIconify: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "SDK-iconify", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const found = [
        ...file.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
        ...file.getDescendantsOfKind(SyntaxKind.JsxElement),
      ].filter(
        (el) =>
          (Node.isJsxElement(el) ? el.getOpeningElement() : el).getTagNameNode().getText() ===
          "iconify-icon",
      );
      for (const element of found) {
        const local = imports.local("Icon", [SDK], SDK);
        if (local === undefined) continue;
        plan.edits.push(...renameTags(element, local, "done"));
      }
      return plan;
    });
  },
};

function withheldReason(module: string, name: string): string | undefined {
  const groups = WIDGET_SURFACE_V2.withheld[module] ?? {};
  return Object.entries(groups).find(([, list]) => list.includes(name))?.[0];
}

export const sdkWithheld: RuleImpl = {
  source(file, ctx) {
    const pending: Pending[] = [];
    for (const module of ["@solidjs/web", "solid-js"]) {
      for (const decl of file.getImportDeclarations()) {
        if (decl.getModuleSpecifierValue() !== module) continue;
        for (const spec of decl.getNamedImports()) {
          const reason = withheldReason(module, spec.getName());
          if (reason === undefined) continue;
          pending.push({
            node: spec,
            status: "fix",
            message: `${spec.getName()} is withheld from widgets (${reason}).`,
          });
        }
      }
    }
    return flushHits(ctx, file, "SDK-withheld", pending);
  },
};

const SPLINE_FILE = "monotone-cubic-path";

export const sdkSpline: RuleImpl = {
  source(file, ctx) {
    const specs = file
      .getImportDeclarations()
      .filter((d) => d.getModuleSpecifierValue() === SDK)
      .flatMap((d) => d.getNamedImports())
      .filter((spec) => spec.getName() === "monotoneCubicPath");
    if (!specs.length) return [];
    const target = relative(ctx.root, join(dirname(file.getFilePath()), `${SPLINE_FILE}.ts`))
      .split(sep)
      .join("/");
    if (ctx.read(target) === null) ctx.write(target, SPLINE_SOURCE);
    const pending: Pending[] = [];
    for (const spec of specs) {
      const alias = spec.getAliasNode()?.getText();
      const type = spec.isTypeOnly();
      spec.remove();
      addNamed(file, `./${SPLINE_FILE}`, "monotoneCubicPath", {
        ...(alias === undefined ? {} : { alias }),
        type,
      });
    }
    const node = findSpecifier(file, `./${SPLINE_FILE}`, "monotoneCubicPath");
    if (node) pending.push({ node, status: "done" });
    for (const decl of file.getImportDeclarations()) {
      if (decl.getModuleSpecifierValue() === SDK && !decl.getNamedImports().length) {
        if (!decl.getDefaultImport() && !decl.getNamespaceImport()) decl.remove();
      }
    }
    return flushHits(ctx, file, "SDK-spline", pending);
  },
};
