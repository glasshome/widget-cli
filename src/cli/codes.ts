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
  | "upload_failed"
  | "cli_unsupported"
  | "invalid_bump"
  | "invalid_request"
  | "missing_flag_no_tty"
  | "missing_scope"
  | "name_required"
  | "min_sdk_below_floor"
  | "floor_unknown"
  | "hub_refused"
  | "hub_timeout"
  | "chunks_unsupported"
  | "no_stable_dash"
  | "publish_cancelled";

export interface CliRefusal {
  code: CliCode | HubErrorCode;
  message: string;
  next?: string;
}
