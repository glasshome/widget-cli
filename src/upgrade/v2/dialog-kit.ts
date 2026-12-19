import type { SourceFile } from "ts-morph";
import { tagsNamed } from "./jsx-tools";
import { localsOf, SDK, UI_MODULES } from "./sdk-kit";
import type { Plan } from "./solid-edit";

export const UI_AND_SDK: readonly string[] = [SDK, ...UI_MODULES];

export const dialogTags = (file: SourceFile) =>
  tagsNamed(file, localsOf(file, [SDK], "WidgetDialog"));

export const emptyPlan = (): Plan => ({ edits: [], held: [] });
