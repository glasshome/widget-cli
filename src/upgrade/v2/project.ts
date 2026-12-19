import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Node, type SourceFile, SyntaxKind } from "ts-morph";
import semver from "semver";
import { COMMANDS, MOVED, RETIRED } from "../../cli/commands";
import { findInstallRoot } from "../../cli/project";
import { renderScaffold } from "../../scaffold/render";
import type { RuleId } from "../rules";
import { isTestFile } from "./ast";
import { type Plan, rewriteFile } from "./solid-edit";
import type { RuleContext, RuleHit, RuleImpl } from "./engine";

type Json = Record<string, unknown>;

const SDK = "@glasshome/widget-sdk";
const CLI = "@glasshome/widget-cli";
const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const TESTING_LIBRARY = "@solidjs/testing-library";
const TESTING_LIBRARY_PIN = "1.0.0-rc.2";
const BUILD_TOOLS = [
  "vite",
  "vite-plugin-solid",
  "@solidjs/vite-plugin",
  "@types/bun",
  "@glasshome/ui",
  "@glasshome/sync-layer",
];
const TEMPLATE_KEYS = [
  "name",
  "version",
  "type",
  "description",
  "files",
  "scripts",
  "peerDependencies",
  "devDependencies",
];
const TEMPLATE_SCRIPTS: Readonly<Record<string, string>> = {
  build: "tsc --noEmit && vite build",
  typecheck: "tsc --noEmit",
  dev: "vite build --watch",
};
const TEMPLATE_MISE = '[tools]\nnode = "22"\nbun = "1.3"';
const WORKFLOW_SCRIPT_TARGET: Readonly<Record<string, string>> = {
  build: "bun widget build",
  typecheck: "bun widget build",
  dev: "bun widget dev",
};
const INVOKE = /(glasshome-widget|bun widget|bun [^\s&|;]*cli\.ts)\s+([a-z][\w-]*)([^&|;\n]*)/g;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function plainHit(
  rule: RuleId,
  file: string,
  line: number,
  status: RuleHit["status"],
  message?: string,
): RuleHit {
  return { rule, file, line, status, ...(message === undefined ? {} : { message }) };
}

export function lineOf(text: string, needle: string, from = 0): number {
  const at = text.indexOf(needle, from);
  return at < 0 ? 1 : text.slice(0, at).split("\n").length;
}

interface PackageFile {
  data: Json;
  text: string;
}

function readPackage(ctx: RuleContext): PackageFile | null {
  const text = ctx.read("package.json");
  if (text === null) return null;
  try {
    const data: unknown = JSON.parse(text);
    return isRecord(data) ? { data, text } : null;
  } catch {
    return null;
  }
}

function packageText(pkg: PackageFile, data: Json): string {
  const indent = /^[ \t]+(?=")/m.exec(pkg.text)?.[0];
  return `${JSON.stringify(data, null, indent)}${pkg.text.endsWith("\n") ? "\n" : ""}`;
}

function majorOf(range: unknown): number | undefined {
  if (typeof range !== "string" || !semver.validRange(range)) return undefined;
  return semver.minVersion(range)?.major;
}

function declared(data: Json, name: string): { section: string; range: string } | null {
  for (const section of SECTIONS) {
    const entries = data[section];
    const range = isRecord(entries) ? entries[name] : undefined;
    if (typeof range === "string") return { section, range };
  }
  return null;
}

function removeEverywhere(data: Json, name: string): void {
  for (const section of SECTIONS) {
    const entries = data[section];
    if (isRecord(entries)) delete entries[name];
  }
}

function setDev(data: Json, name: string, range: string): void {
  removeEverywhere(data, name);
  const dev = isRecord(data.devDependencies) ? data.devDependencies : {};
  data.devDependencies = dev;
  dev[name] = range;
}

function sortedDev(data: Json): void {
  if (!isRecord(data.devDependencies)) return;
  const dev = data.devDependencies;
  data.devDependencies = Object.fromEntries(
    Object.keys(dev)
      .sort()
      .map((key) => [key, dev[key]]),
  );
}

export const packageDeps: RuleImpl = {
  project(_root, ctx) {
    const pkg = readPackage(ctx);
    if (!pkg) return [];
    const pin = (name: string) => ctx.pins[name] ?? "";
    const old = (name: string, newest: number) => {
      const found = declared(pkg.data, name);
      if (!found || (found.range === pin(name) && found.section === "devDependencies"))
        return false;
      const major = majorOf(found.range);
      return major !== undefined && major <= newest;
    };
    const [sdk, solid, cli, typescript] = [
      old(SDK, 1),
      old("solid-js", 1),
      old(CLI, 0),
      old("typescript", 5),
    ];
    if (!(sdk || solid || cli || typescript)) return [];
    const data = structuredClone(pkg.data);
    const move = (name: string, matched: boolean) => {
      const found = declared(data, name);
      const major = majorOf(found?.range);
      if (matched || !found || (major !== undefined && major <= 1)) setDev(data, name, pin(name));
    };
    if (sdk) move(SDK, true);
    if (sdk || solid) {
      move("solid-js", solid);
      move("@solidjs/web", false);
    }
    if (cli) move(CLI, true);
    if (typescript) move("typescript", true);
    if (isRecord(data.peerDependencies) && !Object.keys(data.peerDependencies).length) {
      delete data.peerDependencies;
    }
    sortedDev(data);
    const text = packageText(pkg, data);
    ctx.write("package.json", text);
    return [plainHit("P-deps", "package.json", lineOf(text, `"${SDK}"`), "done")];
  },
};

function installedPeers(root: string, ctx: RuleContext, name: string): Json {
  const path = join("node_modules", name, "package.json");
  const hoisted = join(findInstallRoot(root).root, path);
  const text = ctx.read(path) ?? (existsSync(hoisted) ? readFileSync(hoisted, "utf8") : null);
  try {
    const peers = text === null ? undefined : (JSON.parse(text) as Json).peerDependencies;
    return isRecord(peers) ? peers : {};
  } catch {
    return {};
  }
}

export const packageSolid1: RuleImpl = {
  project(root, ctx) {
    const pkg = readPackage(ctx);
    if (!pkg) return [];
    const names = new Set(
      SECTIONS.flatMap((section) => {
        const entries = pkg.data[section];
        return isRecord(entries) ? Object.keys(entries) : [];
      }),
    );
    return [...names].flatMap((name) => {
      const range = installedPeers(root, ctx, name)["solid-js"];
      if (majorOf(range) !== 1) return [];
      return [
        plainHit(
          "P-deps-solid1",
          "package.json",
          lineOf(pkg.text, `"${name}"`),
          "fix",
          `${name} peers on solid-js ${String(range)}`,
        ),
      ];
    });
  },
};

function statementsOf(file: SourceFile) {
  return [file, ...file.getDescendantsOfKind(SyntaxKind.Block)].map((node) => node.getStatements());
}

function callText(node: Node): string | undefined {
  return Node.isExpressionStatement(node) ? node.getExpression().getText() : undefined;
}

function flushesItself(write: Node): boolean {
  const call = Node.isExpressionStatement(write) ? write.getExpression() : undefined;
  const callee = call && Node.isCallExpression(call) ? call.getExpression() : undefined;
  if (!callee || !Node.isIdentifier(callee)) return false;
  return callee.getDefinitionNodes().some((def) => {
    const init = Node.isVariableDeclaration(def) ? def.getInitializer() : undefined;
    const fn = init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init)) ? init : def;
    const body = Node.isFunctionDeclaration(fn) || fn === init ? fn : undefined;
    return !!body
      ?.getDescendantsOfKind(SyntaxKind.CallExpression)
      .some((inner) => inner.getExpression().getText() === "flush");
  });
}

const FLUSH_ADDED =
  "A flush() now sits between the write and this read, so the read sees the write. Remove it if the test means the value before the flush.";

export const solidTesting: RuleImpl = {
  source(file, ctx) {
    if (!isTestFile(ctx, file)) return [];
    return rewriteFile(ctx, file, "P-testing", (_f, imports) => {
      const plan: Plan = { edits: [], held: [] };
      for (const statements of statementsOf(file)) {
        statements.forEach((write, index) => {
          const read = statements[index + 1];
          const isWrite = /^set[A-Z]\w*\(/.test(callText(write) ?? "") && !flushesItself(write);
          if (!isWrite || !read || !callText(read)?.startsWith("expect(")) return;
          const flush = imports.local("flush", ["solid-js"], "solid-js");
          if (flush === undefined) {
            plan.held.push({ start: read.getStart(), status: "fix" });
            return;
          }
          const text = file.getFullText();
          const indent = text.slice(
            text.lastIndexOf("\n", read.getStart() - 1) + 1,
            read.getStart(),
          );
          plan.edits.push({
            start: read.getStart(),
            end: read.getStart(),
            text: `${flush}();\n${indent}`,
            status: "check",
            message: FLUSH_ADDED,
          });
        });
      }
      return plan;
    });
  },
  project(_root, ctx) {
    const pkg = readPackage(ctx);
    const found = pkg && declared(pkg.data, TESTING_LIBRARY);
    if (!pkg || !found || found.range === TESTING_LIBRARY_PIN || majorOf(found.range) !== 0) {
      return [];
    }
    const data = structuredClone(pkg.data);
    const section = data[found.section];
    if (isRecord(section)) section[TESTING_LIBRARY] = TESTING_LIBRARY_PIN;
    const text = packageText(pkg, data);
    ctx.write("package.json", text);
    return [plainHit("P-testing", "package.json", lineOf(text, `"${TESTING_LIBRARY}"`), "done")];
  },
};

function isTemplatePackage(data: Json): boolean {
  const dev = isRecord(data.devDependencies) ? data.devDependencies : {};
  return (
    Object.keys(data).every((key) => TEMPLATE_KEYS.includes(key)) &&
    data.version === "0.1.0" &&
    Bun.deepEquals(data.files, ["dist"]) &&
    Bun.deepEquals(data.scripts, { ...TEMPLATE_SCRIPTS, widget: "glasshome-widget" }) &&
    ["vite", "vite-plugin-solid", "@types/bun"].every((name) => name in dev)
  );
}

function importedModules(text: string): string[] {
  const found = text.matchAll(/(?:from\s*|import\s*\(?\s*|require\(\s*)["']([^"']+)["']/g);
  return [...found].flatMap((match) => (match[1] ? [match[1]] : []));
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function projectFiles(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return ["node_modules", "dist", ".git"].includes(entry.name) ? [] : projectFiles(root, path);
    }
    return SOURCE_EXT.test(entry.name) ? [path] : [];
  });
}

function toolsInUse(root: string, ctx: RuleContext): (name: string) => boolean {
  const modules = projectFiles(root).flatMap((path) => importedModules(ctx.read(path) ?? ""));
  let types: unknown[] = [];
  try {
    const tsconfig: unknown = Bun.JSONC.parse(ctx.read("tsconfig.json") ?? "{}");
    const listed =
      isRecord(tsconfig) && isRecord(tsconfig.compilerOptions)
        ? tsconfig.compilerOptions.types
        : [];
    types = Array.isArray(listed) ? listed : [];
  } catch {
    types = [];
  }
  return (name) => {
    const bare = name.replace(/^@types\//, "");
    return (
      types.some(
        (entry) => entry === name || entry === bare || String(entry).startsWith(`${bare}/`),
      ) ||
      modules.some(
        (mod) => mod === bare || mod.startsWith(`${bare}/`) || mod.startsWith(`${bare}:`),
      )
    );
  };
}

function templateScaffold(pkg: PackageFile, ctx: RuleContext): string {
  const rendered = JSON.parse(
    renderScaffold({ name: "x", description: "" })["package.json"] ?? "{}",
  );
  return `${JSON.stringify({ ...rendered, name: pkg.data.name, devDependencies: ctx.pins }, null, 2)}\n`;
}

export const packageTools: RuleImpl = {
  project(root, ctx) {
    const hits: RuleHit[] = [];
    const mise = ctx.read(".mise.toml");
    if (mise !== null && mise.trim() === TEMPLATE_MISE) {
      ctx.write(".mise.toml", null);
      hits.push(plainHit("P-pkg", ".mise.toml", 1, "done"));
    }
    const pkg = readPackage(ctx);
    if (!pkg) return hits;
    if (isTemplatePackage(pkg.data)) {
      ctx.write("package.json", templateScaffold(pkg, ctx));
      return [...hits, plainHit("P-pkg", "package.json", 1, "done")];
    }
    const used = toolsInUse(root, ctx);
    const data = structuredClone(pkg.data);
    const scripts = isRecord(data.scripts) ? Object.entries(data.scripts) : [];
    const caller = (name: string) => {
      const command = escapeRegExp(name.replace(/^@types\//, ""));
      const call = new RegExp(`(^|[\\s&|;(])${command}(\\s|$)`);
      return scripts.find(
        ([key, value]) =>
          typeof value === "string" && TEMPLATE_SCRIPTS[key] !== value && call.test(value),
      )?.[0];
    };
    const declaredTools = BUILD_TOOLS.filter((name) => declared(data, name) && !used(name));
    const unused = declaredTools.filter((name) => caller(name) === undefined);
    for (const name of unused) removeEverywhere(data, name);
    const text = unused.length ? packageText(pkg, data) : pkg.text;
    if (unused.length) ctx.write("package.json", text);
    const kept = declaredTools.flatMap((name) => {
      const script = caller(name);
      if (script === undefined) return [];
      const line = lineOf(text, `"${script}"`, text.indexOf('"scripts"'));
      return [
        plainHit(
          "P-pkg",
          "package.json",
          line,
          "fix",
          `${name} stays: the ${script} script still calls it`,
        ),
      ];
    });
    const removed = unused.length
      ? [plainHit("P-pkg", "package.json", lineOf(pkg.text, `"${unused[0]}"`), "done")]
      : [];
    return [...hits, ...removed, ...kept];
  },
};

function flagsWithValue(command: string): Set<string> {
  const spec = COMMANDS[command as keyof typeof COMMANDS]?.flags ?? {};
  return new Set(
    Object.entries(spec)
      .filter(([, flag]) => flag.type === "string")
      .map(([name]) => `--${name}`),
  );
}

function previewArgs(rest: string): string {
  const withValue = flagsWithValue(MOVED.preview ?? "dev");
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (!token.startsWith("-")) out.push("--name", token);
    else {
      out.push(token);
      if (withValue.has(token) && tokens[i + 1] !== undefined) out.push(tokens[(i += 1)] ?? "");
    }
  }
  if (!out.includes("--png")) out.push("--png");
  return out.join(" ");
}

function rewriteScript(value: string): { value: string; fixes: string[] } {
  const fixes: string[] = [];
  const rewritten = value.replace(INVOKE, (whole, inv: string, word: string, rest: string) => {
    if (word === "connect") return `${inv} dev --dash${rest}`;
    if (word === "preview") return `${inv} ${MOVED.preview} ${previewArgs(rest)}`;
    if ((word === "validate" || word === "info") && !rest.trim()) return `${inv} ${RETIRED[word]}`;
    if (word === "migrate" && !rest.trim()) return `${inv} ${RETIRED.migrate}`;
    if (word === "migrate") fixes.push(`migrate${rest} is gone: use ${RETIRED.migrate}`);
    if (word === "login") fixes.push(`login is gone: use ${RETIRED.login}`);
    if (word === "publish" && /--bump[ =]keep\b/.test(rest)) {
      fixes.push("--bump keep is gone: pass patch, minor or major");
    }
    if (word === "publish" && rest.includes("--lower-floor")) {
      fixes.push("--lower-floor is gone: raise the floor with --min-sdk <version>");
    }
    return whole;
  });
  return { value: rewritten, fixes };
}

function workflowPaths(root: string): string[] {
  try {
    return readdirSync(join(root, ".github/workflows"))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => `.github/workflows/${name}`);
  } catch {
    return [];
  }
}

function renameDeleted(line: string, deleted: readonly string[]): string {
  return line.replace(/bun run ([\w-]+)/g, (whole, name: string) =>
    deleted.includes(name) ? (WORKFLOW_SCRIPT_TARGET[name] ?? whole) : whole,
  );
}

function rewriteWorkflows(root: string, ctx: RuleContext, deleted: readonly string[]): RuleHit[] {
  return workflowPaths(root).flatMap((path) => {
    const text = ctx.read(path);
    if (text === null) return [];
    const lines = text.split("\n");
    const hits: RuleHit[] = [];
    const next = lines.map((line, index) => {
      const changed = rewriteScript(renameDeleted(line, deleted));
      if (changed.value !== line) hits.push(plainHit("P-scripts", path, index + 1, "check"));
      for (const fix of changed.fixes)
        hits.push(plainHit("P-scripts", path, index + 1, "fix", fix));
      return changed.value;
    });
    ctx.write(path, next.join("\n"));
    return hits;
  });
}

function packageScripts(
  pkg: PackageFile,
  ctx: RuleContext,
): { deleted: string[]; hits: RuleHit[] } {
  const scripts = pkg.data.scripts;
  if (!isRecord(scripts)) return { deleted: [], hits: [] };
  const next: Json = { ...scripts };
  const deleted = Object.keys(TEMPLATE_SCRIPTS).filter(
    (key) => next[key] === TEMPLATE_SCRIPTS[key],
  );
  for (const key of deleted) delete next[key];
  if (deleted.length) next.widget ??= "glasshome-widget";
  const fixes: [string, string][] = [];
  for (const [key, value] of Object.entries(next)) {
    if (typeof value !== "string") continue;
    const result = rewriteScript(value);
    next[key] = result.value;
    fixes.push(...result.fixes.map((fix): [string, string] => [key, fix]));
  }
  const text = packageText(pkg, { ...pkg.data, scripts: next });
  if (text !== pkg.text) ctx.write("package.json", text);
  const from = lineOf(text, '"scripts"');
  const hits = fixes.map(([key, fix]) =>
    plainHit(
      "P-scripts",
      "package.json",
      lineOf(text, `"${key}"`, text.indexOf('"scripts"')),
      "fix",
      fix,
    ),
  );
  return {
    deleted,
    hits: text === pkg.text ? hits : [plainHit("P-scripts", "package.json", from, "done"), ...hits],
  };
}

export const packageScriptsRule: RuleImpl = {
  project(root, ctx) {
    const pkg = readPackage(ctx);
    const own = pkg ? packageScripts(pkg, ctx) : { deleted: [], hits: [] };
    return [...own.hits, ...rewriteWorkflows(root, ctx, own.deleted)];
  },
};
