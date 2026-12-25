import type { CliRefusal } from "../cli/codes";

function fieldList(fields: string): string {
  return fields
    .split(",")
    .map((entry) => {
      const [field = "", reason = ""] = entry.split(":");
      return `${field} (${reason})`;
    })
    .join(", ");
}

function migrateStepRequired(detail: string, fallback: string | undefined): CliRefusal {
  const [step = "", fields = ""] = detail.split(" ");
  if (!/^[1-9]\d*$/.test(step) || fields === "") {
    return {
      code: "migrate_step_required",
      message: fallback ?? "Saved homes cannot read the new settings.",
      next: "Add a migrate step to defineWidget, one above the version you last published.",
    };
  }
  return {
    code: "migrate_step_required",
    message: `Saved homes cannot read the new settings: ${fieldList(fields)}.`,
    next: `Add migrate step ${step} to defineWidget, one above the version you last published (${Number(step) - 1}).`,
  };
}

function asRecord(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Words a Hub refusal for the author; an answer with no code is just its status. */
export function hubRefusal(status: number, body: unknown): CliRefusal {
  const answer = asRecord(body);
  const code = text(answer.code);
  const detail = text(answer.detail);
  if (code === undefined) return { code: "hub_refused", message: `The Hub answered ${status}.` };
  if (code === "migrate_step_required") {
    return migrateStepRequired(detail ?? "", text(answer.message));
  }
  if (code === "config_version_lowered" && detail !== undefined) {
    return {
      code,
      message: `The Hub already holds migrate steps up to ${detail}.`,
      next: `Number the new migrate step above ${detail}.`,
    };
  }
  if (code === "already_published") {
    return {
      code,
      message: `${detail ?? "This version"} is already on the Hub.`,
    };
  }
  if (
    code === "invalid_body" &&
    /Unrecognized keys?:.*"releaseNotes"/.test(text(answer.error) ?? "")
  ) {
    return {
      code,
      message: "This Hub does not take release notes yet. Publish again without --notes.",
    };
  }
  return {
    code,
    message: text(answer.message) ?? text(answer.error) ?? `The Hub answered ${status}.`,
  };
}
