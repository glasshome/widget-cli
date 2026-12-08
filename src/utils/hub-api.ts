import type { PublishRequestSchema } from "@glasshome/widget-contract";
import { type DashRelease, dashReleasesSchema } from "@glasshome/widget-contract/dash-releases";
import type { Clock } from "@glasshome/widget-contract/clock";
import type { z } from "zod";
import { type HubReply, hubFetch } from "./hub-fetch";
import type { SidecarEntry } from "./sidecars";

const DASH_RELEASES_TIMEOUT_MS = 10_000;

export async function fetchDashReleases(
  hubUrl: string,
  signal: AbortSignal = AbortSignal.timeout(DASH_RELEASES_TIMEOUT_MS),
): Promise<DashRelease[]> {
  const res = await fetch(`${hubUrl}/api/widgets/dash-releases`, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  return dashReleasesSchema.parse(await res.json());
}

export type PublishRequest = z.input<typeof PublishRequestSchema>;

interface PublishRequestResponse {
  uploadUrl: string;
  cdnUrl: string;
  widgetId: string;
  versionId: string;
  version?: string;
  cssUploadUrl?: string;
  cssUrl?: string;
  uploads?: Record<string, string>;
  /** Something the Hub wants the publisher to act on, such as renewing the login. */
  notice?: string;
}

interface PublishConfirmResponse {
  success: boolean;
  bundleUrl: string;
  cssUrl?: string;
}

/** What the Hub answered to a refused call: its status and the body it sent, parsed when it was JSON. */
function hubAnswer(res: HubReply): Error & { status: number; body: unknown } {
  let body: unknown = res.text;
  try {
    body = JSON.parse(res.text);
  } catch {}
  return Object.assign(new Error(`HTTP ${res.status} ${res.statusText}`), {
    status: res.status,
    body,
  });
}

async function postPublish<T>(
  step: string,
  hubUrl: string,
  token: string,
  body: unknown,
  clock?: Clock,
): Promise<T> {
  const res = await hubFetch(
    step,
    `${hubUrl}/api/widgets/publish`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    },
    clock,
  );
  if (!res.ok) throw hubAnswer(res);
  return JSON.parse(res.text) as T;
}

export function requestPublish(
  hubUrl: string,
  token: string,
  request: PublishRequest,
  clock?: Clock,
): Promise<PublishRequestResponse> {
  return postPublish("asking to publish", hubUrl, token, request, clock);
}

export function confirmPublish(
  hubUrl: string,
  token: string,
  versionId: string,
  files: SidecarEntry[],
  clock?: Clock,
): Promise<PublishConfirmResponse> {
  return postPublish(
    "confirming the publish",
    hubUrl,
    token,
    { action: "confirm", versionId, files },
    clock,
  );
}

export async function uploadToR2(
  uploadUrl: string,
  bundleBuffer: Uint8Array,
  contentType = "application/javascript",
  clock?: Clock,
): Promise<void> {
  const res = await hubFetch(
    "uploading files",
    uploadUrl,
    {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: bundleBuffer as unknown as BodyInit,
    },
    clock,
  );
  if (!res.ok) throw new Error(`R2 upload failed (${res.status}): ${res.text}`);
}
