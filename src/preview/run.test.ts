import { expect, test } from "bun:test";
import { devMode } from "./run";

test("dev opens the board unless --png asks for pictures", () => {
  expect(devMode({})).toEqual({ ok: true, mode: "board" });
  expect(devMode({ theme: "dark", sizes: "150x156" })).toEqual({ ok: true, mode: "board" });
  expect(devMode({ png: true, theme: "dark" })).toEqual({ ok: true, mode: "single" });
  expect(devMode({ png: true, sizes: "150x156,340x242" })).toEqual({ ok: true, mode: "sweep" });
});

test("a sweep does not take --isolate", () => {
  expect(devMode({ png: true, sizes: "150x156", isolate: true })).toMatchObject({
    ok: false,
    refusal: { code: "sweep_isolate" },
  });
});

test("flags that drive a browser need --png", () => {
  expect(devMode({ click: "Turn on" })).toEqual({
    ok: false,
    refusal: {
      code: "needs_png",
      message: "--click drives a browser, so it runs with --png.",
      next: "Run the same command with --png",
    },
  });
  expect(devMode({ eval: "1" })).toMatchObject({ ok: false, refusal: { code: "needs_png" } });
  expect(devMode({ isolate: true })).toMatchObject({ ok: false, refusal: { code: "needs_png" } });
});
