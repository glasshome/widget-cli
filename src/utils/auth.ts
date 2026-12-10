import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { log, spinner } from "@clack/prompts";
import { type Clock, systemClock } from "@glasshome/widget-contract/clock";
import open from "open";
import { type HubReply, hubFetch } from "./hub-fetch";

interface HubAuth {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  hubUrl: string;
}

interface HostAuth {
  token: string;
  expiresAt: number;
}

interface StoredAuthFile {
  hub?: HubAuth;
  hosts: Record<string, HostAuth>;
  legacy?: Record<string, unknown>;
}

const authDir = () => join(homedir(), ".glasshome");
const authFile = () => join(authDir(), "auth.json");

function ensureDir(): void {
  if (!existsSync(authDir())) {
    mkdirSync(authDir(), { recursive: true, mode: 0o700 });
  }
}

const isLegacy = (raw: Record<string, unknown>): boolean =>
  raw.hub === undefined && (typeof raw.accessToken === "string" || typeof raw.token === "string");

function parseAuth(path: string): StoredAuthFile | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    const hosts = (raw.hosts ?? {}) as Record<string, HostAuth>;
    if (isLegacy(raw)) {
      const { hosts: _hosts, ...legacy } = raw;
      return { hosts, legacy };
    }
    return { hub: raw.hub as HubAuth | undefined, hosts };
  } catch {
    return null;
  }
}

/** The stored login file; null when there is none, it cannot be read, or it holds the legacy shape. */
export function readAuth(path: string): StoredAuthFile | null {
  const parsed = parseAuth(path);
  return parsed && !parsed.legacy ? parsed : null;
}

/** True while the auth file holds a login in the shape older CLIs wrote; `publish --re-auth` replaces it. */
export function hasLegacyLogin(path: string = authFile()): boolean {
  return parseAuth(path)?.legacy !== undefined;
}

function readAuthFile(): StoredAuthFile {
  return parseAuth(authFile()) ?? { hosts: {} };
}

function writeAuthFile(data: StoredAuthFile): void {
  ensureDir();
  const { legacy, ...current } = data;
  writeFileSync(authFile(), JSON.stringify({ ...legacy, ...current }, null, 2), { mode: 0o600 });
}

// --- Host-keyed token storage (for device auth / widget connect) ---

export function storeHostToken(host: string, token: string, expiresAt: number): void {
  const data = readAuthFile();
  data.hosts[host] = { token, expiresAt };
  writeAuthFile(data);
}

export function getHostToken(host: string): string | null {
  const data = readAuthFile();
  const entry = data.hosts[host];
  if (!entry) return null;
  // Return null if expired (60s buffer)
  if (Date.now() >= entry.expiresAt - 60_000) return null;
  return entry.token;
}

export function clearHostToken(host: string): void {
  const data = readAuthFile();
  delete data.hosts[host];
  writeAuthFile(data);
}

// --- Hub auth storage (for widget publishing) ---

function storeToken(hubData: HubAuth): void {
  const data = readAuthFile();
  data.hub = hubData;
  data.legacy = undefined;
  writeAuthFile(data);
}

function getStoredAuth(): HubAuth | null {
  return readAuthFile().hub ?? null;
}

/** The stored hub login's access token while it is for this hub and not about to end; the device tokens `dev` keeps are never read. */
export function usableHubToken(stored: HubAuth | null, hubUrl: string, now: number): string | null {
  if (!stored || stored.hubUrl !== hubUrl) return null;
  return now < stored.expiresAt - 60_000 ? stored.accessToken : null;
}

export async function getToken(hubUrl: string): Promise<string | null> {
  return usableHubToken(getStoredAuth(), hubUrl, Date.now()) ?? (await renewHubToken(hubUrl));
}

/** Trades the stored refresh token for a new access token; null when there is none or the hub refuses it. */
export async function renewHubToken(hubUrl: string): Promise<string | null> {
  const stored = getStoredAuth();
  if (!stored?.refreshToken || stored.hubUrl !== hubUrl) return null;

  try {
    const res = await hubFetch("renewing the login", `${hubUrl}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: stored.refreshToken,
        client_id: "glasshome-widget-cli",
      }),
    });

    if (!res.ok) return null;

    const tokenData = JSON.parse(res.text) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    storeToken({
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token ?? stored.refreshToken,
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      hubUrl: stored.hubUrl,
    });

    return tokenData.access_token;
  } catch {
    return null;
  }
}

const loginEnded = () =>
  Object.assign(
    new Error(
      "Your GlassHome Hub login has ended. Run `glasshome-widget publish --re-auth`, then try again.",
    ),
    { status: 401 },
  );

const isUnauthorized = (err: unknown): boolean =>
  err instanceof Error && "status" in err && err.status === 401;

/**
 * Runs hub calls with one token; the first 401 renews it and retries once, since the
 * hub can end an access token before its expiry (a browser sign-out ends it at once).
 */
export function renewingCaller(
  initial: string,
  renew: () => Promise<string | null>,
): <T>(request: (token: string) => Promise<T>) => Promise<T> {
  let token = initial;
  let renewed = false;
  return async (request) => {
    try {
      return await request(token);
    } catch (err) {
      if (!isUnauthorized(err)) throw err;
      const next = renewed ? null : await renew();
      renewed = true;
      if (!next) throw loginEnded();
      token = next;
    }
    try {
      return await request(token);
    } catch (err) {
      throw isUnauthorized(err) ? loginEnded() : err;
    }
  };
}

export function clearToken(): void {
  const data = readAuthFile();
  delete data.hub;
  data.legacy = undefined;
  writeAuthFile(data);
}

const DEFAULT_HUB = "https://glasshome.app";

export const storedHubUrl = (): string | undefined => getStoredAuth()?.hubUrl;

/** The Hub a publish goes to: the flag, else the stored login's Hub unless that is a local one. */
export function resolveHub(
  stored: string | undefined,
  flag: string | undefined,
): { url: string; note: string | null } {
  if (flag) return { url: flag, note: null };
  if (!stored) return { url: DEFAULT_HUB, note: null };
  if (stored.includes("localhost") || stored.includes("127.0.0.1")) {
    return {
      url: DEFAULT_HUB,
      note: `Your stored login is for ${stored}; publishing to ${DEFAULT_HUB}. Pass --hub to choose.`,
    };
  }
  return { url: stored, note: null };
}

// --- OAuth device authorization grant (RFC 8628) ---

const CLI_CLIENT_ID = "glasshome-widget-cli";

export interface DeviceGrant {
  deviceCode: string;
  userCode: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

export type DevicePollOutcome =
  | { kind: "authorized"; token: string; expiresIn: number }
  | { kind: "missing_token" }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "error"; code: string | number }
  | { kind: "failed"; message: string }
  | { kind: "timeout" };

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface DevicePollDeps {
  fetch: FetchFn;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

const realPollDeps: DevicePollDeps = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

export async function deviceAuthorize(
  api: string,
  fetchImpl: FetchFn = realPollDeps.fetch,
): Promise<DeviceGrant> {
  const res = await fetchImpl(`${api}/api/auth/device/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: CLI_CLIENT_ID }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in: number;
    interval?: number;
  };
  if (!data.device_code) throw new Error("Device authorization returned no device code");
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUriComplete:
      data.verification_uri_complete ??
      `${data.verification_uri}?user_code=${encodeURIComponent(data.user_code)}`,
    expiresIn: data.expires_in,
    interval: data.interval ?? 5,
  };
}

export async function pollDeviceToken(
  api: string,
  grant: DeviceGrant,
  deps: DevicePollDeps = realPollDeps,
): Promise<DevicePollOutcome> {
  const deadline = deps.now() + grant.expiresIn * 1000;
  let interval = grant.interval;

  while (deps.now() < deadline) {
    await deps.sleep(interval * 1000);

    try {
      const res = await deps.fetch(`${api}/api/auth/device/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: grant.deviceCode,
          client_id: CLI_CLIENT_ID,
        }),
      });

      if (res.ok) {
        // better-auth's device plugin returns an OAuth bundle whose access_token is the session token.
        const data = (await res.json()) as { access_token?: string; expires_in?: number };
        if (!data.access_token) return { kind: "missing_token" };
        return { kind: "authorized", token: data.access_token, expiresIn: data.expires_in ?? 0 };
      }

      const errData = (await res.json()) as { error?: string };
      switch (errData.error) {
        case "slow_down":
          interval = Math.min(interval + 5, 30);
          continue;
        case "authorization_pending":
          continue;
        case "access_denied":
          return { kind: "denied" };
        case "expired_token":
          return { kind: "expired" };
        default:
          return { kind: "error", code: errData.error ?? res.status };
      }
    } catch (err) {
      return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
    }
  }

  return { kind: "timeout" };
}

// --- Helpers ---

export function extractHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // Bare host:port or path-less string
    return url.replace(/^https?:\/\//, "").split("/")[0] ?? url;
  }
}

// --- Hub login (browser OAuth with PKCE, for widget publishing) ---

// Public client: PKCE authenticates it, no client secret. The redirect is an
// IP-loopback URI (RFC 8252) registered on the hub.
const REDIRECT_HOST = "127.0.0.1";
const REDIRECT_PORT = 9274;
const REDIRECT_URI = `http://${REDIRECT_HOST}:${REDIRECT_PORT}/callback`;
const LOGIN_TIMEOUT_MS = 120_000;

// offline_access gets a refresh token, so a login renews for the hub's 30 days instead of ending after an hour.
const SCOPE = "openid profile email offline_access widgets:publish";
const SIGN_IN_MAX_AGE_SECONDS = 86_400;

function base64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export function authorizeUrl(hub: string, pkce: { challenge: string; state: string }): URL {
  const url = new URL(`${hub}/api/auth/oauth2/authorize`);
  url.searchParams.set("client_id", CLI_CLIENT_ID);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", pkce.state);
  url.searchParams.set("scope", SCOPE);
  // The hub's 30 days count from the browser sign-in, so ask for one no older than a day.
  url.searchParams.set("max_age", String(SIGN_IN_MAX_AGE_SECONDS));
  return url;
}

export async function loginToHub(hub: string, clock: Clock = systemClock): Promise<void> {
  // Generate PKCE parameters
  const codeVerifier = base64url(randomBytes(32));
  const codeChallenge = base64url(createHash("sha256").update(codeVerifier).digest());
  const state = randomBytes(16).toString("hex");

  const s = spinner();

  // Start local callback server
  const { code, receivedState } = await new Promise<{
    code: string;
    receivedState: string;
  }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      server.close();
      reject(new Error("Login timed out, no response from browser within 120 seconds."));
    }, LOGIN_TIMEOUT_MS);

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", `http://${REDIRECT_HOST}:${REDIRECT_PORT}`);

      if (url.pathname !== "/callback") {
        res.writeHead(404);
        res.end("Not found");
        return;
      }

      const code = url.searchParams.get("code");
      const receivedState = url.searchParams.get("state");
      const error = url.searchParams.get("error");

      if (error) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html><head><script>window.close()</script></head><body></body></html>");
        clearTimeout(timeout);
        server.close();
        reject(new Error(`OAuth error: ${error}`));
        return;
      }

      if (!code || !receivedState) {
        res.writeHead(400);
        res.end("Missing code or state");
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><head><script>window.close()</script></head><body></body></html>");

      clearTimeout(timeout);
      server.close();
      resolve({ code, receivedState });
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timeout);
      reject(
        new Error(
          err.code === "EADDRINUSE"
            ? `Port ${REDIRECT_PORT} is in use, so the browser login cannot report back. Close what holds it and run again.`
            : `The login could not listen on port ${REDIRECT_PORT}: ${err.message}`,
        ),
      );
    });

    server.listen(REDIRECT_PORT, REDIRECT_HOST, () => {
      const authUrl = authorizeUrl(hub, { challenge: codeChallenge, state });

      log.info(`Opening browser for login at ${hub}`);
      s.start("Waiting for browser login...");
      open(authUrl.toString()).catch(() => {
        log.warn(`Could not open browser. Visit this URL manually:\n  ${authUrl.toString()}`);
      });
    });
  });

  s.stop("Browser login complete");

  // Verify state (spinner already stopped, use log, not s.stop)
  if (receivedState !== state) {
    throw new Error("State mismatch. Possible CSRF attack.");
  }

  // Exchange code for tokens
  s.start("Exchanging code for tokens...");

  let tokenRes: HubReply;
  let userRes: HubReply;
  let tokenData: { access_token: string; refresh_token: string; expires_in: number };
  try {
    tokenRes = await hubFetch(
      "exchanging the login code",
      `${hub}/api/auth/oauth2/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: codeVerifier,
          client_id: CLI_CLIENT_ID,
        }),
      },
      clock,
    );
    if (!tokenRes.ok) throw new Error(`Token exchange failed: ${tokenRes.text}`);
    tokenData = JSON.parse(tokenRes.text);
    s.message("Fetching user info...");
    userRes = await hubFetch(
      "reading the account",
      `${hub}/api/auth/oauth2/userinfo`,
      { headers: { Authorization: `Bearer ${tokenData.access_token}` } },
      clock,
    );
    if (!userRes.ok) throw new Error("Could not fetch user info.");
  } catch (err) {
    s.stop("Login failed");
    throw err;
  }

  const userInfo = JSON.parse(userRes.text) as {
    name?: string;
    email?: string;
    sub?: string;
    username?: string;
  };
  const displayName = userInfo.name || userInfo.email || userInfo.sub || "unknown";
  // Store tokens
  storeToken({
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token,
    expiresAt: Date.now() + tokenData.expires_in * 1000,
    hubUrl: hub,
  });

  s.stop("Logged in successfully");
  log.success(`Authenticated as ${displayName}`);
  log.info(`Hub: ${hub}`);
}
