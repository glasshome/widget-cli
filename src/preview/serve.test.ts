import { expect, test } from "bun:test";
import { stageUrl } from "./serve";

const server = {
  base: "http://127.0.0.1:1/index.html",
  withManifest: new Set<string>(),
  withCss: new Set<string>(),
};

test("a sheet request asks the stage to open that dialog tab", () => {
  const url = new URL(
    stageUrl(server, { widget: "climate", ex: 0, theme: "dark", sheet: "controls" }),
  );
  expect(url.searchParams.get("sheet")).toBe("controls");
});

test("a plain request opens no dialog", () => {
  const url = new URL(stageUrl(server, { widget: "climate", ex: 0, theme: "dark" }));
  expect(url.searchParams.has("sheet")).toBe(false);
});
