import type { SdkMajor } from "@glasshome/widget-contract/sdk-version";
import semver from "semver";
import type { CliRefusal } from "../cli/codes";
import { UPGRADE_LINE } from "../cli/names";
import { getInstalledSdkVersion } from "./sdk-version";

function installedSdkMajor(cwd: string): SdkMajor {
  const version = getInstalledSdkVersion(cwd);
  if (!version) {
    throw new Error("No @glasshome/widget-sdk installed here. Run `bun install` first.");
  }
  const major = semver.major(version);
  if (major !== 1 && major !== 2) {
    throw new Error(`@glasshome/widget-sdk ${version} is installed; this CLI builds SDK 2.`);
  }
  return major;
}

export function sdkMajorRefusal(major: SdkMajor): CliRefusal | null {
  if (major === 2) return null;
  return {
    code: "sdk_major_unsupported",
    message: `This project builds with @glasshome/widget-sdk ${major}. widget-cli 1 builds SDK 2 projects.`,
    next: UPGRADE_LINE,
  };
}

/** Why this project's installed SDK cannot build here, or null when it can. */
export function projectSdkRefusal(cwd: string): CliRefusal | null {
  try {
    return sdkMajorRefusal(installedSdkMajor(cwd));
  } catch (err) {
    return { code: "build_failed", message: err instanceof Error ? err.message : String(err) };
  }
}
