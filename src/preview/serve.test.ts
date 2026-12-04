import { expect, test } from "bun:test";
import { stageUrl } from "./serve";

const server = (withFiles: string[]) => ({
  base: "http://127.0.0.1:1/index.html",
  withManifest: new Set<string>(),
  withCss: new Set<string>(),
  withFiles: new Set(withFiles),
});

test("a widget with built files is staged with its files folder, and one without is not", () => {
  const files = (names: string[]) =>
    new URL(stageUrl(server(names), { widget: "area", ex: 0, theme: "light" })).searchParams.get(
      "files",
    );
  expect(files(["area"])).toBe("/widget-files/local/local/area/0.0.0/files/");
  expect(files([])).toBeNull();
});
