import type { CliRefusal } from "./codes";

export function requireFlag(
  flag: string,
  value: string | undefined,
  isTTY: boolean,
): CliRefusal | null {
  if (value !== undefined || isTTY) return null;
  return {
    code: "missing_flag_no_tty",
    message: `${flag} is required when stdin is not a terminal.`,
  };
}
