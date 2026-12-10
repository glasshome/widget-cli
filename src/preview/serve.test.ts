import { expect, test } from "bun:test";
import { stageUrl } from "./serve";

const server = {
  base: "http://127.0.0.1:1/index.html",
  withCss: new Set<string>(),
  withFiles: new Set<string>(),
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

test("a widget with built files is staged with its files folder, and one without is not", () => {
  const files = (names: string[]) =>
    new URL(
      stageUrl({ ...server, withFiles: new Set(names) }, { widget: "area", ex: 0, theme: "light" }),
    ).searchParams.get("files");
  expect(files(["area"])).toBe("/widget-files/local/local/area/0.0.0/files/");
  expect(files([])).toBeNull();
});
