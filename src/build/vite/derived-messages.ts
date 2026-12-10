import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { compileCatalogSource } from "@glasshome/widget-contract/catalog-build";
import type { Plugin } from "vite";
import { sharedKeyFilter } from "../shared-keys";
import { isSharedFolder } from "./discover";

const IMPORT_NAME = "__glasshomeDerivedMessages";
const SHARED_NAME = "__glasshomeSharedMessages";
const SHARED_ID = "\0glasshome-shared-messages";
const SHARED_MARK = "__GLASSHOME_SHARED_MESSAGES__";
const SHARED_MARK_PATTERN = new RegExp(`["']${SHARED_MARK}["']`);

const hasEnglish = (dir: string) => existsSync(join(dir, "locales", "en.json"));

function sharedFoldersWithEnglish(srcDir: string): string[] {
  if (!existsSync(srcDir)) return [];
  return readdirSync(srcDir)
    .sort()
    .filter((name) => isSharedFolder(name) && hasEnglish(join(srcDir, name)));
}

const SHARED_SPECIFIER = /["']\.\.\/(common|_[^/"']+)/g;

function sharedSpecifiers(srcDir: string, folder: string): string[] {
  const dir = join(srcDir, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) => [...readFileSync(join(dir, file), "utf8").matchAll(SHARED_SPECIFIER)])
    .flatMap(([, next]) => (next ? [next] : []));
}

/** Whether the widget's folder, or a shared folder it names, names a shared folder with English. */
function reachesSharedEnglish(srcDir: string, widget: string): boolean {
  const seen = new Set<string>();
  const queue = [widget];
  for (let folder = queue.pop(); folder !== undefined; folder = queue.pop()) {
    for (const next of sharedSpecifiers(srcDir, folder)) {
      if (seen.has(next)) continue;
      if (hasEnglish(join(srcDir, next))) return true;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/** The compiled English of the shared folders the chunk imports from, cut to the keys the widget's code names. */
function sharedMessages(
  srcDir: string,
  widget: string,
  moduleIds: readonly string[],
): Record<string, unknown> {
  const paths = moduleIds.map((id) => relative(srcDir, id.split("?")[0] ?? id).split(sep));
  const imported = new Set(paths.map((parts) => parts[0]));
  const sharedFiles = paths
    .filter((parts) => parts.length > 1 && isSharedFolder(parts[0] ?? ""))
    .map((parts) => parts.join("/"));
  const keep = sharedKeyFilter(dirname(srcDir), widget, sharedFiles);
  const out: Record<string, unknown> = {};
  for (const folder of sharedFoldersWithEnglish(srcDir)) {
    if (!imported.has(folder)) continue;
    const file = join(srcDir, folder, "locales", "en.json");
    for (const [key, parts] of Object.entries(
      compileCatalogSource(readFileSync(file, "utf-8"), file),
    )) {
      if (!key.startsWith("manifest.") && keep(key)) out[key] ??= parts;
    }
  }
  return out;
}

/** The entry's source with `messages` handed to its `defineWidget` call, or null when the call already has the key. */
async function withDerivedMessages(
  code: string,
  own: boolean,
  shared: boolean,
): Promise<string | null> {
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
  const ownMessages = own ? `${IMPORT_NAME}.messages` : "{}";
  const value = shared
    ? `{ v: 1, messages: { ...${ownMessages}, ...${SHARED_NAME} } }`
    : IMPORT_NAME;
  const imports = [
    own ? `import ${IMPORT_NAME} from "./locales/en.json";\n` : "",
    shared ? `import ${SHARED_NAME} from "${SHARED_ID}";\n` : "",
  ].join("");
  return [imports, code.slice(0, open), ` messages: ${value},`, code.slice(open)].join("");
}

/**
 * Gives a widget with a `locales/en.json`, or with a shared folder that has one, its catalog as
 * `messages` when its `defineWidget` call names none. The shared folders it imports from merge in
 * once the bundle's modules are known, the same merge the English sidecar gets.
 */
export function derivedMessagesPlugin(entry: string): Plugin {
  const srcDir = dirname(dirname(entry));
  return {
    name: "glasshome-widget:derived-messages",
    enforce: "pre",
    resolveId(source) {
      return source === SHARED_ID ? SHARED_ID : null;
    },
    load(id) {
      return id === SHARED_ID ? `export default "${SHARED_MARK}";\n` : null;
    },
    async transform(code, id) {
      if (id !== entry) return null;
      const own = hasEnglish(dirname(id));
      const shared = reachesSharedEnglish(srcDir, basename(dirname(id)));
      if (!own && !shared) return null;
      const next = await withDerivedMessages(code, own, shared);
      return next === null ? null : { code: next, map: null };
    },
    renderChunk(code, chunk) {
      if (!SHARED_MARK_PATTERN.test(code)) return null;
      const messages = JSON.stringify(
        sharedMessages(srcDir, basename(dirname(entry)), chunk.moduleIds),
      );
      return { code: code.replace(SHARED_MARK_PATTERN, () => messages), map: null };
    },
  };
}
