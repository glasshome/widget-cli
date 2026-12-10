import { type Clock, systemClock, withDeadline } from "@glasshome/widget-contract/clock";

export const HUB_DEADLINE_MS = 60_000;

export class HubTimeout extends Error {
  constructor(readonly step: string) {
    super(`The Hub did not answer within ${HUB_DEADLINE_MS / 1000} seconds while ${step}.`);
  }
}

export interface HubReply {
  ok: boolean;
  status: number;
  statusText: string;
  text: string;
}

/** One Hub or CDN call, answer and body read under one deadline; a stall throws HubTimeout naming the step. */
export async function hubFetch(
  step: string,
  url: string,
  init: RequestInit = {},
  clock: Clock = systemClock,
): Promise<HubReply> {
  const controller = new AbortController();
  const work = fetch(url, { ...init, signal: controller.signal }).then(async (res) => ({
    ok: res.ok,
    status: res.status,
    statusText: res.statusText,
    text: await res.text(),
  }));
  const settled = await withDeadline(clock, work, HUB_DEADLINE_MS);
  if (settled.ok) return settled.value;
  controller.abort();
  work.catch(() => {});
  throw new HubTimeout(step);
}
