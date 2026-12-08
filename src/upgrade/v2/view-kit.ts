import type { EntityView } from "@glasshome/widget-sdk";
import { Node, SyntaxKind, type Type } from "ts-morph";

export interface ViewField {
  field: keyof EntityView;
  part?: string;
  scale?: number;
  kinds?: readonly string[];
  note?: string;
}

const NAMES = new Set(["KindEntityView", "OtherEntityView", "EntityView"]);
const MOVED_NOTE =
  "friendlyName, unitOfMeasurement, deviceClass and icon are fields of the view and read the registry before the attribute. Check the value shown.";

const PLAYER = ["media_player"] as const;
const WEATHER = ["weather"] as const;

export const VIEW_FIELDS = {
  current_temperature: { field: "current", kinds: ["climate", "water_heater"] },
  current_humidity: { field: "humidity", kinds: ["climate"] },
  "humidifier:current_humidity": { field: "current", kinds: ["humidifier"] },
  hvac_action: { field: "activity", kinds: ["climate"] },
  "humidifier:action": { field: "activity", kinds: ["humidifier"] },
  preset_mode: { field: "preset", kinds: ["climate", "fan"] },
  fan_mode: { field: "fanMode", kinds: ["climate"] },
  "humidifier:mode": { field: "mode", kinds: ["humidifier"] },
  brightness: { field: "level", scale: 100 / 255, kinds: ["light"] },
  percentage: { field: "level", kinds: ["fan"] },
  color_temp_kelvin: { field: "colorTemp", kinds: ["light"] },
  effect: { field: "effect", kinds: ["light"] },
  oscillating: { field: "oscillating", kinds: ["fan"] },
  current_direction: { field: "direction", kinds: ["fan"] },
  current_position: { field: "position", kinds: ["cover", "valve"] },
  current_tilt_position: { field: "tilt", kinds: ["cover"] },
  volume_level: { field: "volume", scale: 100, kinds: PLAYER },
  is_volume_muted: { field: "muted", kinds: PLAYER },
  shuffle: { field: "shuffle", kinds: PLAYER },
  repeat: { field: "repeat", kinds: PLAYER },
  sound_mode: { field: "soundMode", kinds: PLAYER },
  source: { field: "source", kinds: PLAYER },
  group_members: { field: "members", kinds: PLAYER },
  media_title: { field: "media", part: "title", kinds: PLAYER },
  media_artist: { field: "media", part: "artist", kinds: PLAYER },
  media_album_name: { field: "media", part: "album", kinds: PLAYER },
  media_duration: { field: "media", part: "duration", kinds: PLAYER },
  media_position: { field: "media", part: "position", kinds: PLAYER },
  battery_level: { field: "battery" },
  brand: { field: "brand", kinds: ["camera"] },
  model_name: { field: "model", kinds: ["camera"] },
  motion_detection: { field: "motionDetection", kinds: ["camera"] },
  "weather:temperature": { field: "current", kinds: WEATHER },
  "weather:temperature_unit": { field: "unitOfMeasurement", kinds: WEATHER },
  "weather:humidity": { field: "humidity", kinds: WEATHER },
  apparent_temperature: { field: "feelsLike", kinds: WEATHER },
  uv_index: { field: "uvIndex", kinds: WEATHER },
  wind_speed: { field: "wind", part: "speed", kinds: WEATHER },
  wind_bearing: { field: "wind", part: "bearing", kinds: WEATHER },
  wind_speed_unit: { field: "wind", part: "unit", kinds: WEATHER },
  "weather:pressure": { field: "pressure", part: "value", kinds: WEATHER },
  pressure_unit: { field: "pressure", part: "unit", kinds: WEATHER },
  "weather:visibility": { field: "visibility", part: "value", kinds: WEATHER },
  visibility_unit: { field: "visibility", part: "unit", kinds: WEATHER },
  friendly_name: { field: "friendlyName", note: MOVED_NOTE },
  unit_of_measurement: { field: "unitOfMeasurement", note: MOVED_NOTE },
  device_class: { field: "deviceClass", note: MOVED_NOTE },
  icon: { field: "icon", note: MOVED_NOTE },
} as const satisfies Readonly<Record<string, ViewField>>;

const TABLE: Readonly<Record<string, ViewField>> = VIEW_FIELDS;

export interface ViewOf {
  kind: string | undefined;
}

function memberKind(type: Type): { named: boolean; kind?: string } {
  const name = type.getAliasSymbol()?.getName() ?? type.getSymbol()?.getName() ?? "";
  if (!NAMES.has(name)) return { named: false };
  const [arg] = type.getAliasTypeArguments();
  return arg?.isStringLiteral()
    ? { named: true, kind: arg.getText().replace(/^"|"$/g, "") }
    : { named: true };
}

export function viewOf(node: Node): ViewOf | undefined {
  const own = viewOfType(node.getType());
  if (own || !Node.isCallExpression(node) || node.getArguments().length) return own;
  return viewOfType(node.getExpression().getType());
}

export function viewOfType(whole: Type): ViewOf | undefined {
  const type = whole.getNonNullableType();
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  const found = members.map(memberKind);
  if (!found.length || found.some((m) => !m.named)) return undefined;
  const [first] = found;
  return { kind: found.length === 1 ? first?.kind : undefined };
}

export function fieldRow(kind: string | undefined, key: string): ViewField | undefined {
  if (kind === undefined) return undefined;
  const direct = TABLE[`${kind}:${key}`];
  if (direct) return direct;
  const bare = TABLE[key];
  return bare && (bare.kinds === undefined || bare.kinds.includes(kind)) ? bare : undefined;
}

export interface AttributeRead {
  receiver: Node;
  read: Node;
  key: string | undefined;
  optional: boolean;
}

export function attributeRead(access: Node): AttributeRead | undefined {
  if (!Node.isPropertyAccessExpression(access) || access.getName() !== "attributes") {
    return undefined;
  }
  const receiver = access.getExpression();
  if (!viewOf(receiver)) return undefined;
  const outer = access.getParent();
  const optional = access.hasQuestionDotToken();
  if (Node.isPropertyAccessExpression(outer) && outer.getExpression() === access) {
    return {
      receiver,
      read: outer,
      key: outer.getName(),
      optional: optional || outer.hasQuestionDotToken(),
    };
  }
  if (
    Node.isElementAccessExpression(outer) &&
    outer.getExpression() === access &&
    Node.isStringLiteral(outer.getArgumentExpression())
  ) {
    const arg = outer.getArgumentExpression();
    return {
      receiver,
      read: outer,
      key: Node.isStringLiteral(arg) ? arg.getLiteralText() : undefined,
      optional: optional || outer.hasQuestionDotToken(),
    };
  }
  return { receiver, read: access, key: undefined, optional };
}

export function isWriteTarget(node: Node): boolean {
  const parent = node.getParent();
  if (
    Node.isBinaryExpression(parent) &&
    parent.getLeft() === node &&
    parent.getOperatorToken().getKind() >= SyntaxKind.FirstAssignment &&
    parent.getOperatorToken().getKind() <= SyntaxKind.LastAssignment
  ) {
    return true;
  }
  return Node.isDeleteExpression(parent) || Node.isPostfixUnaryExpression(parent);
}

export const keyAccess = (key: string): string =>
  /^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;

export const literalText = (node: Node | undefined): string | undefined =>
  node && Node.isStringLiteral(node) ? node.getLiteralText() : undefined;

export function paren(node: Node, text: string): string {
  const parent = node.getParent();
  const free =
    Node.isParenthesizedExpression(parent) ||
    Node.isVariableDeclaration(parent) ||
    Node.isReturnStatement(parent) ||
    Node.isExpressionStatement(parent) ||
    Node.isJsxExpression(parent) ||
    Node.isPropertyAssignment(parent) ||
    Node.isIfStatement(parent) ||
    (Node.isArrowFunction(parent) && parent.getBody() === node) ||
    (Node.isCallExpression(parent) && parent.getExpression() !== node) ||
    (Node.isConditionalExpression(parent) && parent.getCondition() !== node);
  return free ? text : `(${text})`;
}
