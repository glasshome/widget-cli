import { expect, test } from "bun:test";
import { cli } from "../../test-fixtures/run-copy";
import { COMMANDS, MOVED, parseCommand, RETIRED, renderHelp } from "./commands";

test("six commands, retired names and the moved one", () => {
  expect(Object.keys(COMMANDS)).toEqual(["create", "add", "dev", "build", "publish", "upgrade"]);
  expect(RETIRED).toEqual({
    connect: "dev --dash <url>",
    validate: "build",
    info: "build",
    login: "publish --re-auth",
    migrate: "upgrade",
  });
  expect(MOVED).toEqual({ preview: "dev" });
});

test("a retired name answers with its replacement", () => {
  expect(parseCommand(["connect", "http://x"])).toEqual({
    ok: false,
    refusal: {
      code: "command_retired",
      message: "connect is retired.",
      next: "bun widget dev --dash <url>",
    },
  });
});

test("preview answers command_moved", () => {
  expect(parseCommand(["preview", "--name", "clock"])).toEqual({
    ok: false,
    refusal: {
      code: "command_moved",
      message: "preview is part of dev.",
      next: "Run bun widget dev",
    },
  });
});

test("flags are strict and a value list is enforced", () => {
  expect(parseCommand(["publish", "--scop", "glasshome"])).toMatchObject({
    ok: false,
    refusal: { code: "unknown_flag", message: "publish takes no --scop." },
  });
  expect(parseCommand(["publish", "--bump", "keep"])).toMatchObject({
    ok: false,
    refusal: { code: "flag_value_refused", message: "--bump takes patch, minor or major." },
  });
  expect(parseCommand(["publish", "--bump", "patch"])).toMatchObject({ ok: true });
});

test("a bare name is refused with the flag that takes it", () => {
  expect(parseCommand(["dev", "clock"])).toMatchObject({
    ok: false,
    refusal: { code: "positional_refused", next: "bun widget dev --name clock" },
  });
});

test("bare, help and version", () => {
  expect(parseCommand([])).toEqual({ ok: true, command: "help", flags: {} });
  expect(parseCommand(["build", "--help"])).toEqual({ ok: true, command: "help", flags: {} });
  expect(parseCommand(["--version"])).toEqual({ ok: true, command: "version", flags: {} });
});

test("--name repeats", () => {
  expect(parseCommand(["dev", "--name", "a", "--name", "b"])).toMatchObject({
    ok: true,
    flags: { name: ["a", "b"] },
  });
});

test("flag tables", () => {
  expect(COMMANDS.dev.flags).toEqual({
    name: { type: "string", multiple: true },
    dash: { type: "string" },
    "re-auth": { type: "boolean" },
    png: { type: "boolean" },
    sizes: { type: "string" },
    theme: { type: "string" },
    example: { type: "string" },
    at: { type: "string" },
    config: { type: "string" },
    service: { type: "string", multiple: true },
    click: { type: "string" },
    eval: { type: "string" },
    sheet: { type: "string" },
    isolate: { type: "boolean" },
  });
  expect(COMMANDS.upgrade.flags).toEqual({
    to: { type: "string" },
    dry: { type: "boolean" },
    json: { type: "boolean" },
    "allow-dirty": { type: "boolean" },
  });
  expect(COMMANDS.publish.flags).toEqual({
    name: { type: "string" },
    scope: { type: "string" },
    bump: { type: "string", values: ["patch", "minor", "major"] },
    hub: { type: "string" },
    "re-auth": { type: "boolean" },
    "min-sdk": { type: "string" },
    "allow-prerelease-dash": { type: "boolean" },
    notes: { type: "string" },
    "notes-file": { type: "string" },
    json: { type: "boolean" },
  });
});

test("help lists every command", () => {
  for (const name of Object.keys(COMMANDS)) expect(renderHelp()).toContain(`  ${name}`);
});

test("the binary exits 1 on a retired name and 0 on bare help", () => {
  const retired = cli(import.meta.dir, ["validate"]);
  expect(retired.exitCode).toBe(1);
  expect(retired.stderr.toString()).toContain("bun widget build");
  expect(cli(import.meta.dir, []).exitCode).toBe(0);
});

test("--dir may come before the command", () => {
  expect(parseCommand(["--dir", "widgets", "build", "--name", "a"])).toMatchObject({
    ok: true,
    command: "build",
    flags: { dir: "widgets", name: ["a"] },
  });
  expect(parseCommand(["--dir=widgets", "publish"])).toMatchObject({
    ok: true,
    command: "publish",
    flags: { dir: "widgets" },
  });
});
