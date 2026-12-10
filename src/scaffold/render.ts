import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { titleCase } from "../build/derive-manifest";
import { getCliVersion } from "../utils/version";
import pins from "./pins.json";

const { "@glasshome/widget-sdk": sdkPin, ...otherPins } = pins;

export const SCAFFOLD_PINS: Readonly<Record<string, string>> = {
  "@glasshome/widget-sdk": sdkPin,
  "@glasshome/widget-cli": getCliVersion(),
  ...otherPins,
};

const TEMPLATE_DIR = resolve(import.meta.dir, "../../template");
const SUFFIX = ".template";

export interface ScaffoldInput {
  name: string;
  description: string;
  scope?: string;
}

function templateFiles(dir: string = TEMPLATE_DIR): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? templateFiles(path) : [path];
  });
}

function pascalName(name: string): string {
  return titleCase(name).replaceAll(" ", "");
}

function widgetPath(relativePath: string, name: string): string {
  if (relativePath.startsWith("src/")) return `src/${name}/${relativePath.slice(4)}`;
  return relativePath;
}

function fill(content: string, values: Record<string, string>): string {
  return content.replace(
    /PROJECT_NAME|PROJECT_DESCRIPTION|WIDGET_NAME/g,
    (key) => values[key] ?? key,
  );
}

export function renderScaffold(input: ScaffoldInput): Record<string, string> {
  const packageName = input.scope ? `@${input.scope}/${input.name}` : input.name;
  const values = {
    PROJECT_NAME: input.name,
    PROJECT_DESCRIPTION: input.description,
    WIDGET_NAME: pascalName(input.name),
  };
  const files: Record<string, string> = {};
  for (const path of templateFiles()) {
    const target = relative(TEMPLATE_DIR, path).slice(0, -SUFFIX.length);
    const raw = readFileSync(path, "utf-8");
    if (target === "package.json") {
      const pkg = JSON.parse(raw);
      files[target] =
        `${JSON.stringify({ ...pkg, name: packageName, devDependencies: SCAFFOLD_PINS }, null, 2)}\n`;
    } else if (target === "src/index.tsx") {
      const code = fill(raw, { ...values, PROJECT_DESCRIPTION: JSON.stringify(input.description) });
      files[widgetPath(target, input.name)] = code;
    } else {
      files[widgetPath(target, input.name)] = fill(raw, values);
    }
  }
  return files;
}
