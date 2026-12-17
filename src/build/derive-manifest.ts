import type { ExampleSetup, WidgetManifest } from "@glasshome/widget-contract";

type Size = WidgetManifest["minSize"];
type Example = ExampleSetup & { label?: string; size: Size; config: Record<string, unknown> };

export interface AuthorManifest {
  name?: string;
  minSize: Size;
  maxSize: Size;
  defaultSize?: Size;
  examples?: Example[];
}

export interface DerivedManifest {
  name: string;
  defaultSize: Size;
  examples: Example[];
}

export function titleCase(folder: string): string {
  return folder
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function deriveManifest(input: {
  folder: string;
  authored: AuthorManifest;
  defaultConfig: Record<string, unknown>;
}): DerivedManifest {
  const { authored } = input;
  const name = authored.name ?? titleCase(input.folder);
  const defaultSize = authored.defaultSize ?? authored.examples?.[0]?.size ?? authored.minSize;
  const examples = authored.examples?.length
    ? authored.examples
    : [{ label: name, size: defaultSize, config: input.defaultConfig }];
  return { name, defaultSize, examples };
}
