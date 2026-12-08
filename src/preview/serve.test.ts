import { expect, test } from "bun:test";
import { stageUrl } from "./serve";

const server = {
  base: "http://127.0.0.1:1/index.html",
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

test("a request always names the built manifest", () => {
  const url = new URL(stageUrl(server, { widget: "hello", ex: 0, theme: "light" }));
  expect(url.searchParams.get("man")).toBe("/manifest/hello.json");
});
