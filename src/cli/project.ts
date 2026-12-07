import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CliRefusal } from "./codes";

const SDK_PACKAGE = "@glasshome/widget-sdk";
const DEPENDENCY_SECTIONS = ["dependencies", "devDependencies", "peerDependencies"] as const;

function nearestPackageDir(start: string): string | null {
  let dir = resolve(start);
  while (!existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return dir;
}

function dependsOnSdk(packageJson: unknown): boolean {
  if (typeof packageJson !== "object" || packageJson === null) return false;
  const sections = packageJson as Record<string, unknown>;
  return DEPENDENCY_SECTIONS.some((section) => {
    const deps = sections[section];
    return typeof deps === "object" && deps !== null && SDK_PACKAGE in deps;
  });
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

export function findProject(
  start: string,
): { ok: true; root: string } | { ok: false; refusal: CliRefusal } {
  const root = nearestPackageDir(start);
  if (root === null) {
    return {
      ok: false,
      refusal: {
        code: "not_a_project",
        message: `No widget project at ${resolve(start)}: no package.json in it or above it.`,
      },
    };
  }
  if (dependsOnSdk(readJson(join(root, "package.json")))) return { ok: true, root };
  return {
    ok: false,
    refusal: {
      code: "not_a_project",
      message: `No widget project at ${root}: its package.json does not depend on ${SDK_PACKAGE}.`,
    },
  };
}
