import type { HubErrorCode } from "@glasshome/widget-contract";

type CliCode =
  | "not_a_project"
  | "typescript_missing"
  | "tsconfig_missing"
  | "typecheck_failed"
  | "build_failed"
  | "widget_not_found"
  | "sdk_major_unsupported"
  | "compiler_above_cap"
  | "no_widgets"
  | "stage_no_guest"
  | "auth_failed"
  | "upload_failed";

export interface CliRefusal {
  code: CliCode | HubErrorCode;
  message: string;
  next?: string;
}
