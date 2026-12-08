import type { Command } from "@glasshome/widget-contract";

export interface ServiceCommand {
  command: Command;
  value?: unknown;
  data?: string | { low: string; high: string };
  scale?: number;
  toggle?: true;
  hs?: true;
}

const POWER = [
  "light",
  "switch",
  "fan",
  "humidifier",
  "siren",
  "remote",
  "media_player",
  "climate",
  "water_heater",
  "input_boolean",
] as const;

const entries: [string, ServiceCommand[]][] = [];
const add = (pair: string, ...rows: ServiceCommand[]) => entries.push([pair, rows]);

for (const domain of POWER) {
  add(`${domain}.turn_on`, { command: "power", value: true });
  add(`${domain}.turn_off`, { command: "power", value: false });
  add(`${domain}.toggle`, { command: "power", toggle: true });
}
add("lock.lock", { command: "locked", value: true });
add("lock.unlock", { command: "locked", value: false });

for (const [domain, word] of [
  ["cover", "cover"],
  ["valve", "valve"],
] as const) {
  add(`${domain}.open_${word}`, { command: "open", value: true });
  add(`${domain}.close_${word}`, { command: "open", value: false });
  add(`${domain}.toggle`, { command: "open", toggle: true });
  add(`${domain}.stop_${word}`, { command: "stop" });
  add(`${domain}.set_${word}_position`, { command: "position", data: "position" });
}
add("cover.set_cover_tilt_position", { command: "tilt", data: "tilt_position" });

add(
  "light.turn_on",
  { command: "power", value: true },
  { command: "level", data: "brightness_pct" },
  { command: "color", data: "hs_color", hs: true },
  { command: "colorTemp", data: "color_temp_kelvin" },
  { command: "effect", data: "effect" },
);
add("fan.set_percentage", { command: "level", data: "percentage" });
add("fan.set_preset_mode", { command: "preset", data: "preset_mode" });
add("fan.oscillate", { command: "oscillating", data: "oscillating" });
add("fan.set_direction", { command: "direction", data: "direction" });

add("media_player.media_play", { command: "playing", value: true });
add("media_player.media_pause", { command: "playing", value: false });
add("media_player.media_play_pause", { command: "playing", toggle: true });
add("media_player.media_next_track", { command: "next" });
add("media_player.media_previous_track", { command: "previous" });
add("media_player.volume_set", { command: "volume", data: "volume_level", scale: 100 });
add("media_player.volume_mute", { command: "muted", data: "is_volume_muted" });
add("media_player.media_seek", { command: "seek", data: "seek_position" });
add("media_player.select_source", { command: "source", data: "source" });
add("media_player.shuffle_set", { command: "shuffle", data: "shuffle" });
add("media_player.repeat_set", { command: "repeat", data: "repeat" });
add("media_player.select_sound_mode", { command: "soundMode", data: "sound_mode" });

add(
  "climate.set_temperature",
  { command: "setpoint", data: "temperature" },
  { command: "setpoint", data: { low: "target_temp_low", high: "target_temp_high" } },
);
add("climate.set_hvac_mode", { command: "mode", data: "hvac_mode" });
add("climate.set_preset_mode", { command: "preset", data: "preset_mode" });
add("climate.set_fan_mode", { command: "fanMode", data: "fan_mode" });
add("water_heater.set_temperature", { command: "setpoint", data: "temperature" });
add("water_heater.set_operation_mode", { command: "mode", data: "operation_mode" });
add("humidifier.set_humidity", { command: "setpoint", data: "humidity" });
add("humidifier.set_mode", { command: "mode", data: "mode" });

add("number.set_value", { command: "value", data: "value" });
add("select.select_option", { command: "option", data: "option" });

for (const mode of ["home", "away", "night", "vacation", "custom_bypass"]) {
  add(`alarm_control_panel.alarm_arm_${mode}`, {
    command: "arm",
    value: { mode: `armed_${mode}` },
  });
}
add("alarm_control_panel.alarm_disarm", { command: "arm", value: { mode: "disarmed" } });

add("scene.turn_on", { command: "press" });
add("script.turn_on", { command: "press" });
add("button.press", { command: "press" });

/** Keyed "<domain>.<service>"; a call takes the first row whose `data` names exactly the keys its service data holds. */
export const SERVICE_COMMANDS: Readonly<Record<string, readonly ServiceCommand[]>> =
  Object.fromEntries(entries);
