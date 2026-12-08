import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

const IMPORT_NAME = "__glasshomeDerivedMessages";

/** The entry's source with `messages` handed to its `defineWidget` call, or null when the call already has the key. */
async function withDerivedMessages(code: string): Promise<string | null> {
  const { Node, Project, SyntaxKind } = await import("ts-morph");
  const source = new Project({ useInMemoryFileSystem: true }).createSourceFile("entry.tsx", code);
  const call = source
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .find((candidate) => candidate.getExpression().getText() === "defineWidget");
  const input = call?.getArguments()[0];
  if (!input || !Node.isObjectLiteralExpression(input) || input.getProperty("messages")) {
    return null;
  }
  const open = input.getStart() + 1;
  return [
    `import ${IMPORT_NAME} from "./locales/en.json";\n`,
    code.slice(0, open),
    ` messages: ${IMPORT_NAME},`,
    code.slice(open),
  ].join("");
}

/** Gives a widget with a `locales/en.json` its catalog as `messages` when its `defineWidget` call names none. */
export function derivedMessagesPlugin(entry: string): Plugin {
  return {
    name: "glasshome-widget:derived-messages",
    enforce: "pre",
    async transform(code, id) {
      if (id !== entry || !existsSync(join(dirname(id), "locales", "en.json"))) return null;
      const next = await withDerivedMessages(code);
      return next === null ? null : { code: next, map: null };
    },
  };
}
