import { type JsxAttribute, Node, type SourceFile, SyntaxKind } from "ts-morph";
import { UPGRADE_RULES } from "../rules";
import type { RuleImpl } from "./engine";
import {
  entityHoist,
  Hoister,
  importedCalls,
  localsOf,
  readsVisibleIn,
  scopeFunction,
  SDK,
  translation,
  WIDGET,
} from "./sdk-kit";
import { importedReads, lineRange, removeSpecifier, renameImported } from "./sdk-syntax";
import { type Plan, rewriteFile } from "./solid-edit";
import { doneAt, moveNames } from "./solid-imports";
import { findSpecifier, flushHits, jsxElementsOf, type Pending, ruleWhy } from "./solid-kit";

const HOST_MESSAGES: Readonly<Record<string, string>> = {
  WidgetCtx: "WidgetCtx belongs to the host. A widget that wraps its shell uses <Widget nested>.",
  WidgetSizeCtx: "WidgetSizeCtx belongs to the host. Read widget.size() from useWidget().",
  injectTokens:
    "injectTokens belongs to the host. A widget styles itself with the material variables.",
  HostI18nContext:
    "HostI18nContext belongs to the host. A widget reads its words with useTranslation().",
  CameraSourceContext:
    "CameraSourceContext belongs to the host. Show a camera with <Widget.Camera entity={camera()} />.",
  provideCameraSource:
    "provideCameraSource belongs to the host. Show a camera with <Widget.Camera entity={camera()} />.",
  useCameraSource:
    "useCameraSource belongs to the host. Show a camera with <Widget.Camera entity={camera()} />.",
  SDK_VERSION: "SDK_VERSION belongs to the host. A widget needs no version check.",
  WidgetDebugTab: "WidgetDebugTab is internal. The sheet draws its own debug view.",
  WidgetDebugView: "WidgetDebugView is internal. The sheet draws its own debug view.",
  isPanelControllable: "isPanelControllable is internal. A sheet row decides what it can control.",
  calculateLightGroup:
    'calculateLightGroup is internal. Read the lights with useEntities({ kind: "light" }) and combine them yourself.',
  calculateSensorGroup:
    'calculateSensorGroup is internal. Read the sensors with useEntities({ kind: "sensor" }) and combine them yourself.',
  svgColors: "svgColors is internal. Paint with the --material-* variables.",
  ToneSchema: "ToneSchema is internal. Tone stays a type: import type { Tone }.",
  WidgetManifestSchema: "WidgetManifestSchema is internal. The build checks the manifest.",
  formatSchemaError: "formatSchemaError is internal. The build reports settings errors.",
  deprecations: "deprecations is internal. bun widget build lists deprecated names.",
  formatDeprecation: "formatDeprecation is internal. bun widget build lists deprecated names.",
  SvgColorKey: "SvgColorKey is internal with svgColors.",
  LightGroupResult: "LightGroupResult is internal with calculateLightGroup.",
  SensorGroupResult: "SensorGroupResult is internal with calculateSensorGroup.",
  SensorGroupType: "SensorGroupType is internal with calculateSensorGroup.",
  ServiceCallFn:
    "ServiceCallFn lives on ./host now. A widget calls useEntityCommand, or useHass().callService from @glasshome/widget-sdk/hass.",
  WidgetViewer:
    "WidgetViewer lives on ./host now. A widget reads WidgetMember, { name } | null, from useWidget().member().",
  WidgetDimensions: "WidgetDimensions is gone. useWidget().size() returns { width, height }.",
  WidgetStateStore:
    "WidgetStateStore is host-internal. A widget calls useWidget().state(key, fallback).",
  CameraSource:
    "CameraSource lives on ./host now. A widget uses <Widget.Camera entity={camera()} />.",
  WebRtcSignal: "WebRtcSignal is host-internal. A widget uses <Widget.Camera entity={camera()} />.",
};

function hostNames(): ReadonlySet<string> {
  const rule = UPGRADE_RULES.find((r) => r.id === "C-host-exports");
  return new Set(
    (rule?.names ?? []).flatMap((entry) =>
      typeof entry.names === "string" ? [] : [...entry.names],
    ),
  );
}

export const hostExports: RuleImpl = {
  source(file, ctx) {
    const names = hostNames();
    const pending: Pending[] = [];
    for (const decl of file.getImportDeclarations()) {
      if (decl.getModuleSpecifierValue() !== SDK) continue;
      for (const spec of decl.getNamedImports()) {
        const name = spec.getName();
        if (!names.has(name)) continue;
        pending.push({
          node: spec,
          status: "fix",
          message: HOST_MESSAGES[name] ?? ruleWhy("C-host-exports"),
        });
      }
    }
    return flushHits(ctx, file, "C-host-exports", pending);
  },
};

export const contextType: RuleImpl = {
  source(file, ctx) {
    const move = (from: string) => ({ from, to: "WidgetHandle", modules: [SDK] });
    return [
      ...renameImported(ctx, file, "C-context-type", move("ReactiveWidgetContext")),
      ...renameImported(ctx, file, "C-context-type", move("WidgetContext")),
    ];
  },
};

export const materialTerms: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-material-terms", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      for (const call of importedCalls(file, [SDK], "useMaterial")) {
        const parent = call.getParent();
        const reads =
          Node.isPropertyAccessExpression(parent) &&
          parent.getExpression() === call &&
          parent.getName() === "terms";
        if (!reads) continue;
        const bound = hoister.bind(call, WIDGET);
        if (bound === undefined) continue;
        plan.edits.push({
          start: call.getStart(),
          end: call.getEnd(),
          text: `${bound}.material()`,
          status: "done",
        });
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.length) imports.prune([SDK], "useMaterial");
      return plan;
    });
  },
};

const HANDLE_MEMBER: Readonly<Record<string, string>> = {
  useMaterial: "material",
  useWidgetDashboard: "dashboard",
  useWidgetViewer: "member",
};

function inTry(node: Node): boolean {
  return node.getAncestors().some((a) => {
    const parent = a.getParent();
    return Node.isBlock(a) && Node.isTryStatement(parent) && parent.getTryBlock() === a;
  });
}

export const contextRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-context", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const why = ruleWhy("C-context");
      for (const [hook, member] of Object.entries(HANDLE_MEMBER)) {
        for (const call of importedCalls(file, [SDK], hook)) {
          const bound = hoister.bind(call, WIDGET);
          if (bound === undefined) continue;
          plan.edits.push({
            start: call.getStart(),
            end: call.getEnd(),
            text: `${bound}.${member}`,
            ...(inTry(call)
              ? { status: "check" as const, message: why }
              : { status: "done" as const }),
          });
        }
        if (plan.edits.length) imports.prune([SDK], hook);
      }
      plan.edits.push(...hoister.edits());
      return plan;
    });
  },
};

const LANGUAGE_NAMES = [
  "t",
  "formatNumber",
  "formatDate",
  "formatDateParts",
  "formatRelative",
  "formatTemperature",
  "translateState",
] as const;

export const languageRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-language", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const message = ruleWhy("C-language");
      for (const name of LANGUAGE_NAMES) {
        const reads = importedReads(file, [SDK], name);
        for (const id of reads) {
          if (scopeFunction(id)) {
            const bound = hoister.bind(id, translation(name), { status: "done", shadow: reads });
            if (bound !== undefined && bound !== name) {
              plan.edits.push({ start: id.getStart(), end: id.getEnd(), text: bound });
            }
          } else {
            plan.held.push({ start: id.getStart(), status: "fix", message });
          }
        }
        const spec = findSpecifier(file, SDK, name);
        if (spec && !importedReads(file, [SDK], name).some((id) => !scopeFunction(id))) {
          const { start, end } = removeSpecifier(spec);
          plan.edits.push({ start, end, text: "" });
        }
      }
      plan.edits.push(...hoister.edits());
      return plan;
    });
  },
};

const EQUALITY = new Set(["===", "!==", "==", "!="]);

function stateSetters(file: SourceFile): Set<string> {
  const setters = new Set<string>();
  for (const decl of file.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const pattern = decl.getNameNode();
    const init = decl.getInitializer();
    if (!Node.isArrayBindingPattern(pattern) || !init || !Node.isCallExpression(init)) continue;
    const callee = init.getExpression();
    const holds =
      (Node.isIdentifier(callee) &&
        localsOf(file, [SDK], "useWidgetState").includes(callee.getText())) ||
      (Node.isPropertyAccessExpression(callee) && callee.getName() === "state");
    const setter = pattern.getElements()[1];
    if (holds && setter && Node.isBindingElement(setter)) setters.add(setter.getName());
  }
  return setters;
}

export const stateVerdict: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-state-verdict", () => {
      const plan: Plan = { edits: [], held: [] };
      const setters = stateSetters(file);
      if (!setters.size) return plan;
      for (const compare of file.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
        if (!EQUALITY.has(compare.getOperatorToken().getText())) continue;
        for (const side of [compare.getLeft(), compare.getRight()]) {
          const callee = Node.isCallExpression(side) ? side.getExpression() : undefined;
          if (callee && Node.isIdentifier(callee) && setters.has(callee.getText())) {
            plan.edits.push({
              start: side.getEnd(),
              end: side.getEnd(),
              text: ".kind",
              status: "done",
            });
          }
        }
      }
      return plan;
    });
  },
};

export const copyRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-copy", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const message = ruleWhy("C-copy");
      for (const call of importedCalls(file, [SDK], "copyText")) {
        const parent = call.getParent();
        if (Node.isExpressionStatement(parent)) {
          const { start, end } = lineRange(parent);
          plan.edits.push({ start, end, text: "", status: "check", message });
        } else if (Node.isArrowFunction(parent) && parent.getBody() === call) {
          plan.edits.push({
            start: call.getStart(),
            end: call.getEnd(),
            text: "undefined",
            status: "check",
            message,
          });
        } else {
          plan.held.push({ start: call.getStart(), status: "fix", message });
        }
      }
      for (const call of importedCalls(file, [SDK], "useCopyText")) {
        plan.held.push({ start: call.getStart(), status: "fix", message });
      }
      if (plan.edits.length) imports.prune([SDK], "copyText");
      return plan;
    });
  },
};

export const sheetDormant: RuleImpl = {
  source(file, ctx) {
    const pending: Pending[] = importedCalls(file, [SDK], "useSheetDormant").map((node) => ({
      node,
      status: "fix" as const,
      message: ruleWhy("C-sheet-dormant"),
    }));
    return flushHits(ctx, file, "C-sheet-dormant", pending);
  },
};

const CAMERA_PATH = "@glasshome/widget-sdk/media/camera-stream";

export const cameraStreamPath: RuleImpl = {
  source(file, ctx) {
    const moved = moveNames(file, CAMERA_PATH, () => SDK);
    return flushHits(ctx, file, "C-camera-stream-path", doneAt(file, moved));
  },
};

export const cameraRule: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-camera", (_file, imports) => {
      const plan: Plan = { edits: [], held: [] };
      const hoister = new Hoister(file, imports);
      const message = ruleWhy("C-camera");
      for (const element of jsxElementsOf(file, localsOf(file, [SDK], "CameraStream"))) {
        const attrs = Node.isJsxElement(element)
          ? element.getOpeningElement().getAttributes()
          : element.getAttributes();
        const target = cameraTarget(attrs);
        const scope = scopeFunction(element);
        const reachable =
          target !== undefined && scope !== undefined && readsVisibleIn(target, scope);
        const kept = reachable ? cameraAttributes(attrs) : undefined;
        const local = imports.local("Widget", [SDK], SDK);
        const bound =
          target && kept && Node.isJsxSelfClosingElement(element)
            ? hoister.bind(element, entityHoist(target.getText()))
            : undefined;
        if (!kept || bound === undefined || local === undefined) {
          plan.held.push({ start: element.getStart(), status: "fix", message });
          continue;
        }
        plan.edits.push({
          start: element.getStart(),
          end: element.getEnd(),
          text: `<${local}.Camera entity={${bound}()}${kept.map((a) => ` ${a}`).join("")} />`,
          status: "done",
        });
      }
      for (const call of importedCalls(file, [SDK], "useCamera")) {
        plan.held.push({ start: call.getStart(), status: "fix", message });
      }
      plan.edits.push(...hoister.edits());
      if (plan.edits.some((e) => e.status === "done")) imports.prune([SDK], "CameraStream");
      return plan;
    });
  },
};

function cameraTarget(attrs: readonly Node[]): Node | undefined {
  const attr = attrs.find(
    (a) => Node.isJsxAttribute(a) && a.getNameNode().getText() === "entityId",
  );
  if (!attr || !Node.isJsxAttribute(attr)) return undefined;
  const init = attr.getInitializer();
  if (init && Node.isStringLiteral(init)) return init;
  return init && Node.isJsxExpression(init) ? init.getExpression() : undefined;
}

function keptCameraAttribute(attr: JsxAttribute): string | undefined {
  const name = attr.getNameNode().getText();
  const init = attr.getInitializer();
  const expr = init && Node.isJsxExpression(init) ? init.getExpression()?.getText() : undefined;
  if (name === "entityId") return undefined;
  if (name === "muted" && (init === undefined || expr === "true")) return undefined;
  return name === "kind" ? attr.getText().replace(/^kind/, "via") : attr.getText();
}

function cameraAttributes(attrs: readonly Node[]): string[] | undefined {
  const kept: string[] = [];
  for (const attr of attrs) {
    if (!Node.isJsxAttribute(attr)) return undefined;
    const text = keptCameraAttribute(attr);
    if (text !== undefined) kept.push(text);
  }
  return kept;
}

export const developerRule: RuleImpl = {
  source(file, ctx) {
    const hooks = importedCalls(file, [SDK], "useWidgetContext");
    const bound = new Set<string>();
    for (const call of hooks) {
      const decl = call.getParent();
      if (Node.isVariableDeclaration(decl) && Node.isIdentifier(decl.getNameNode())) {
        bound.add(decl.getName());
      }
    }
    const pending: Pending[] = [];
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression();
      if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== "developer") continue;
      const receiver = callee.getExpression();
      const ours =
        (Node.isIdentifier(receiver) && bound.has(receiver.getText())) ||
        (Node.isCallExpression(receiver) && hooks.includes(receiver));
      if (ours) pending.push({ node: call, status: "fix", message: ruleWhy("C-developer") });
    }
    return flushHits(ctx, file, "C-developer", pending);
  },
};
