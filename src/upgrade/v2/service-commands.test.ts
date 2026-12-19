import { expect, test } from "bun:test";
import { COMMANDS, isKind, KIND_ALIASES } from "@glasshome/widget-contract";
import { SERVICE_COMMANDS } from "./service-commands";

test("every service row names a command its kind serves", () => {
  for (const [pair, rows] of Object.entries(SERVICE_COMMANDS)) {
    const domain = pair.slice(0, pair.indexOf("."));
    const kind = KIND_ALIASES[domain] ?? domain;
    expect(isKind(kind)).toBe(true);
    for (const row of rows) {
      expect((COMMANDS[row.command].kinds as readonly string[]).includes(kind)).toBe(true);
    }
  }
});

test("toggles run the boolean word; helpers and scripts speak switch and scene (R-49, R-53)", () => {
  expect(SERVICE_COMMANDS["light.toggle"]).toEqual([{ command: "power", toggle: true }]);
  expect(SERVICE_COMMANDS["cover.toggle"]).toEqual([{ command: "open", toggle: true }]);
  expect(SERVICE_COMMANDS["media_player.media_play_pause"]).toEqual([
    { command: "playing", toggle: true },
  ]);
  expect(SERVICE_COMMANDS["lock.unlock"]).toEqual([{ command: "locked", value: false }]);
  expect(SERVICE_COMMANDS["input_boolean.toggle"]).toEqual([{ command: "power", toggle: true }]);
  expect(SERVICE_COMMANDS["script.turn_on"]).toEqual([{ command: "press" }]);
  expect(SERVICE_COMMANDS["media_player.volume_set"]).toEqual([
    { command: "volume", data: "volume_level", scale: 100 },
  ]);
  expect(SERVICE_COMMANDS["climate.set_temperature"]).toEqual([
    { command: "setpoint", data: "temperature" },
    { command: "setpoint", data: { low: "target_temp_low", high: "target_temp_high" } },
  ]);
});

test("a fan turns and a player shuffles, repeats and picks a sound mode (R-54)", () => {
  expect(SERVICE_COMMANDS["fan.set_direction"]).toEqual([
    { command: "direction", data: "direction" },
  ]);
  expect(SERVICE_COMMANDS["media_player.shuffle_set"]).toEqual([
    { command: "shuffle", data: "shuffle" },
  ]);
  expect(SERVICE_COMMANDS["media_player.repeat_set"]).toEqual([
    { command: "repeat", data: "repeat" },
  ]);
  expect(SERVICE_COMMANDS["media_player.select_sound_mode"]).toEqual([
    { command: "soundMode", data: "sound_mode" },
  ]);
});
