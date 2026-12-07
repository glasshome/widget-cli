import type { HubErrorCode } from "@glasshome/widget-contract";

type CliCode =
  | "not_a_project"
  | "typescript_missing"
  | "tsconfig_missing"
  | "typecheck_failed"
  | "build_failed"
  | "widget_not_found"
  | "sdk_major_unsupported";

export interface CliRefusal {
  code: CliCode | HubErrorCode;
  message: string;
  next?: string;
}
