import { describe, expect, test } from "bun:test";
import {
  authorizeUrl,
  type DeviceGrant,
  type DevicePollDeps,
  type DevicePollOutcome,
  deviceAuthorize,
  hasLegacyLogin,
  readAuth,
  resolveHub,
  loginToHub,
  pollDeviceToken,
  renewingCaller,
  usableHubToken,
} from "./auth";
import { createServer } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = "http://dash.test";

const grant: DeviceGrant = {
  deviceCode: "dev-123",
  userCode: "ABCD-EFGH",
  verificationUriComplete: `${API}/device?user_code=ABCD-EFGH`,
  expiresIn: 60,
  interval: 5,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

function fakeDeps(responses: Array<Response | Error>) {
  let clock = 0;
  const sleeps: number[] = [];
  const bodies: unknown[] = [];
  const deps: DevicePollDeps = {
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    fetch: (url, init) => {
      expect(url).toBe(`${API}/api/auth/device/token`);
      bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
      const next = responses.shift();
      if (!next) throw new Error("unexpected poll");
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
  return { deps, sleeps, bodies };
}

describe("pollDeviceToken", () => {
  test("keeps polling while pending and returns the token once approved", async () => {
    const { deps, sleeps, bodies } = fakeDeps([
      json(400, { error: "authorization_pending" }),
      json(200, { access_token: "tok", expires_in: 3600 }),
    ]);
    const outcome = await pollDeviceToken(API, grant, deps);
    expect(outcome).toEqual({ kind: "authorized", token: "tok", expiresIn: 3600 });
    expect(sleeps).toEqual([5000, 5000]);
    expect(bodies[0]).toEqual({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: "dev-123",
      client_id: "glasshome-widget-cli",
    });
  });

  test("slow_down widens the interval, capped at 30s", async () => {
    const { deps, sleeps } = fakeDeps([
      ...Array.from({ length: 6 }, () => json(400, { error: "slow_down" })),
      json(200, { access_token: "tok" }),
    ]);
    const outcome = await pollDeviceToken(API, { ...grant, expiresIn: 600 }, deps);
    expect(outcome).toEqual({ kind: "authorized", token: "tok", expiresIn: 0 });
    expect(sleeps).toEqual([5000, 10000, 15000, 20000, 25000, 30000, 30000]);
  });

  test("maps terminal errors to outcomes", async () => {
    const cases: Array<[Response | Error, DevicePollOutcome]> = [
      [json(400, { error: "access_denied" }), { kind: "denied" }],
      [json(400, { error: "expired_token" }), { kind: "expired" }],
      [json(400, { error: "invalid_grant" }), { kind: "error", code: "invalid_grant" }],
      [json(500, {}), { kind: "error", code: 500 }],
      [json(200, {}), { kind: "missing_token" }],
      [new Error("ECONNREFUSED"), { kind: "failed", message: "ECONNREFUSED" }],
    ];
    for (const [response, expected] of cases) {
      const { deps } = fakeDeps([response]);
      expect(await pollDeviceToken(API, grant, deps)).toEqual(expected);
    }
  });

  test("times out when the code expires while still pending", async () => {
    const { deps, sleeps } = fakeDeps(
      Array.from({ length: 2 }, () => json(400, { error: "authorization_pending" })),
    );
    const outcome = await pollDeviceToken(API, { ...grant, expiresIn: 10 }, deps);
    expect(outcome).toEqual({ kind: "timeout" });
    expect(sleeps).toEqual([5000, 5000]);
  });
});

describe("deviceAuthorize", () => {
  test("builds the verification URL when the server omits the complete one", async () => {
    const result = await deviceAuthorize(API, () =>
      Promise.resolve(
        json(200, {
          device_code: "dev-1",
          user_code: "A B",
          verification_uri: `${API}/device`,
          expires_in: 900,
        }),
      ),
    );
    expect(result).toEqual({
      deviceCode: "dev-1",
      userCode: "A B",
      verificationUriComplete: `${API}/device?user_code=A%20B`,
      expiresIn: 900,
      interval: 5,
    });
  });

  test("throws on a non-OK response", async () => {
    const outcome = deviceAuthorize(API, () => Promise.resolve(json(503, {})));
    await expect(outcome).rejects.toThrow("HTTP 503");
  });

  test("throws when the server answers without a device code", async () => {
    const outcome = deviceAuthorize(API, () =>
      Promise.resolve(
        json(200, { user_code: "A", verification_uri: `${API}/device`, expires_in: 900 }),
      ),
    );
    await expect(outcome).rejects.toThrow("no device code");
  });
});

describe("renewingCaller", () => {
  const unauthorized = () => Object.assign(new Error("HTTP 401"), { status: 401 });

  test("a 401 renews the token once and retries the call with it", async () => {
    const seen: string[] = [];
    let renewals = 0;
    const call = renewingCaller("old", async () => {
      renewals += 1;
      return "new";
    });
    const value = await call(async (token) => {
      seen.push(token);
      if (token === "old") throw unauthorized();
      return "published";
    });
    expect(value).toBe("published");
    expect(seen).toEqual(["old", "new"]);
    expect(await call(async (token) => token)).toBe("new");
    expect(renewals).toBe(1);
  });

  test("a second 401 fails, asking for a new login, without renewing again", async () => {
    let renewals = 0;
    const call = renewingCaller("old", async () => {
      renewals += 1;
      return "new";
    });
    await expect(call(async () => Promise.reject(unauthorized()))).rejects.toThrow(
      "glasshome-widget publish --re-auth",
    );
    await expect(call(async () => Promise.reject(unauthorized()))).rejects.toThrow(
      "glasshome-widget publish --re-auth",
    );
    expect(renewals).toBe(1);
  });

  test("a renewal the hub refuses fails, asking for a new login", async () => {
    const call = renewingCaller("old", async () => null);
    await expect(call(async () => Promise.reject(unauthorized()))).rejects.toThrow(
      "glasshome-widget publish --re-auth",
    );
  });

  test("any other failure passes through untouched", async () => {
    let renewals = 0;
    const call = renewingCaller("old", async () => {
      renewals += 1;
      return "new";
    });
    const conflict = Object.assign(new Error("taken"), { status: 409 });
    await expect(call(async () => Promise.reject(conflict))).rejects.toBe(conflict);
    expect(renewals).toBe(0);
  });
});

describe("authorizeUrl", () => {
  test("asks for offline_access, so the login renews instead of ending after an hour", () => {
    const url = authorizeUrl("https://glasshome.app", { challenge: "c", state: "s" });
    expect(url.origin + url.pathname).toBe("https://glasshome.app/api/auth/oauth2/authorize");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([
      "openid",
      "profile",
      "email",
      "offline_access",
      "widgets:publish",
    ]);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:9274/callback");
  });
});

describe("authorizeUrl max_age", () => {
  test("asks for a browser sign-in no older than a day, since the hub dates the login from it", () => {
    const url = authorizeUrl("https://glasshome.app", { challenge: "c", state: "s" });
    expect(url.searchParams.get("max_age")).toBe("86400");
  });
});

describe("usableHubToken", () => {
  const stored = {
    accessToken: "a",
    refreshToken: "r",
    expiresAt: 1_000_000,
    hubUrl: "https://glasshome.app",
  };

  test("a token for a different Hub is refused", () => {
    expect(usableHubToken(stored, "https://other.example", 0)).toBeNull();
  });

  test("the token for this Hub is used until a minute before it ends", () => {
    expect(usableHubToken(stored, "https://glasshome.app", 900_000)).toBe("a");
    expect(usableHubToken(stored, "https://glasshome.app", 950_000)).toBeNull();
    expect(usableHubToken(null, "https://glasshome.app", 0)).toBeNull();
  });
});

describe("loginToHub", () => {
  test("a callback port that is in use refuses with a plain message", async () => {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(9274, "127.0.0.1", resolve));
    try {
      await expect(loginToHub("https://glasshome.app")).rejects.toThrow("Port 9274 is in use");
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
  });
});

describe("the stored login file", () => {
  const file = (body: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), "auth-"));
    const path = join(dir, "auth.json");
    writeFileSync(path, JSON.stringify(body));
    return path;
  };
  const hub = {
    accessToken: "a",
    refreshToken: "r",
    expiresAt: 1,
    hubUrl: "https://glasshome.app",
  };

  test("the legacy shapes read as no login and are named as legacy", () => {
    for (const body of [{ token: "t", hubUrl: "https://glasshome.app" }, hub]) {
      const path = file(body);
      expect(readAuth(path)).toBeNull();
      expect(hasLegacyLogin(path)).toBe(true);
      rmSync(path, { force: true });
    }
  });

  test("the current shape reads back and is not legacy", () => {
    const path = file({ hub, hosts: {} });
    expect(readAuth(path)).toEqual({ hub, hosts: {} });
    expect(hasLegacyLogin(path)).toBe(false);
    rmSync(path, { force: true });
  });

  test("a missing file is no login and not legacy", () => {
    expect(readAuth("/nonexistent/auth.json")).toBeNull();
    expect(hasLegacyLogin("/nonexistent/auth.json")).toBe(false);
  });
});

describe("resolveHub", () => {
  test("a stored local Hub falls back to the default and says so", () => {
    expect(resolveHub("http://localhost:4321", undefined)).toEqual({
      url: "https://glasshome.app",
      note: "Your stored login is for http://localhost:4321; publishing to https://glasshome.app. Pass --hub to choose.",
    });
  });

  test("the flag wins and says nothing", () => {
    expect(resolveHub(undefined, "http://localhost:4321")).toEqual({
      url: "http://localhost:4321",
      note: null,
    });
  });

  test("a stored remote Hub is used, and none means the default", () => {
    expect(resolveHub("https://hub.example", undefined)).toEqual({
      url: "https://hub.example",
      note: null,
    });
    expect(resolveHub(undefined, undefined)).toEqual({ url: "https://glasshome.app", note: null });
  });
});
