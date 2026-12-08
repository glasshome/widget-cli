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
  | "legacy_login"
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
  | "no_stable_dash"
  | "publish_cancelled"
  | "command_retired"
  | "command_moved"
  | "unknown_command"
  | "unknown_flag"
  | "flag_value_refused"
  | "positional_refused"
  | "needs_png"
  | "sweep_isolate"
  | "upgrade_failed"
  | "preview_deps_missing"
  | "preview_failed"
  | "bun_too_old"
  | "dirty_tree"
  | "not_a_repo"
  | "install_failed"
  | "sdk_too_old"
  | "registry_unreachable"
  | "to_wrong_major"
  | "sdk_not_moved";

export interface CliRefusal {
  code: CliCode | HubErrorCode;
  message: string;
  next?: string;
}
