import { COMMANDS } from "@glasshome/widget-contract";
import { Node } from "ts-morph";
import { authoredGrants, type Grant } from "./derived-kit";
import type { RuleImpl } from "./engine";
import { SERVICE_COMMANDS } from "./service-commands";
import { type Plan, rewriteFile } from "./solid-edit";

const JOIN_MESSAGE = (word: string, mapped: readonly string[]) =>
  mapped.length
    ? `${word} names no command. It narrows ./hass calls only; main-lane commands read ${mapped.slice(0, 2).join(" and ")}.`
    : `${word} names no command. It narrows ./hass calls only.`;

const isCommand = (word: string): boolean => Object.hasOwn(COMMANDS, word);

function mapServices(grant: Grant): { next: string[]; unmapped: string[] } {
  const next: string[] = [];
  const unmapped: string[] = [];
  for (const entry of grant.services ?? []) {
    const rows = Object.hasOwn(SERVICE_COMMANDS, `${grant.domain}.${entry}`)
      ? SERVICE_COMMANDS[`${grant.domain}.${entry}`]
      : undefined;
    const words = rows ? rows.map((row) => row.command as string) : [entry];
    if (!rows && !isCommand(entry)) unmapped.push(entry);
    for (const word of words) if (!next.includes(word)) next.push(word);
  }
  return { next, unmapped };
}

export const grantServices: RuleImpl = {
  source(file, ctx) {
    return rewriteFile(ctx, file, "C-grant-services", () => {
      const plan: Plan = { edits: [], held: [] };
      const authored = authoredGrants(file);
      if (!authored) return plan;
      authored.elements.forEach((el, index) => {
        const grant = authored.grants[index];
        if (!grant?.services || !Node.isObjectLiteralExpression(el)) return;
        const prop = el.getProperty("services");
        const list = Node.isPropertyAssignment(prop) ? prop.getInitializer() : undefined;
        if (!list || !Node.isArrayLiteralExpression(list)) return;
        const { next, unmapped } = mapServices(grant);
        if (JSON.stringify(next) !== JSON.stringify(grant.services)) {
          plan.edits.push({
            start: list.getStart(),
            end: list.getEnd(),
            text: `[${next.map((w) => JSON.stringify(w)).join(", ")}]`,
            status: "done",
          });
        }
        for (const word of unmapped) {
          const site = list
            .getElements()
            .find((e) => Node.isStringLiteral(e) && e.getLiteralText() === word);
          plan.held.push({
            start: (site ?? list).getStart(),
            status: "fix",
            message: JOIN_MESSAGE(word, next),
          });
        }
      });
      return plan;
    });
  },
};
