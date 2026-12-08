import type { PublishRequestSchema } from "@glasshome/widget-contract";
import { type DashRelease, dashReleasesSchema } from "@glasshome/widget-contract/dash-releases";
import type { z } from "zod";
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
async function hubAnswer(res: Response): Promise<Error & { status: number; body: unknown }> {
  const raw = await res.text();
  let body: unknown = raw;
  try {
    body = JSON.parse(raw);
  } catch {}
  return Object.assign(new Error(`HTTP ${res.status} ${res.statusText}`), {
    status: res.status,
    body,
  });
}

async function postPublish<T>(hubUrl: string, token: string, body: unknown): Promise<T> {
  const res = await fetch(`${hubUrl}/api/widgets/publish`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await hubAnswer(res);
  return (await res.json()) as T;
}

export function requestPublish(
  hubUrl: string,
  token: string,
  request: PublishRequest,
): Promise<PublishRequestResponse> {
  return postPublish(hubUrl, token, request);
}

export function confirmPublish(
  hubUrl: string,
  token: string,
  versionId: string,
  files: SidecarEntry[],
): Promise<PublishConfirmResponse> {
  return postPublish(hubUrl, token, { action: "confirm", versionId, files });
}

export async function uploadToR2(
  uploadUrl: string,
  bundleBuffer: Uint8Array,
  contentType = "application/javascript",
): Promise<void> {
  const res = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bundleBuffer as unknown as BodyInit,
  });

  if (!res.ok) {
    throw new Error(`R2 upload failed (${res.status}): ${await res.text()}`);
  }
}
