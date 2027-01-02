import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { encodeQrMatrix, renderQrTerminal, rsRemainder } from "../cli/qr.ts";
import { runPair, runSessions } from "../cli/pair.ts";
import {
  defaultModelOf,
  modelOptions,
  modelProviders,
  NO_MODELS_CONFIGURED,
} from "../src/models.ts";
import {
  normalizeBackupCode,
  PAIR_MAX_ATTEMPTS,
  PAIR_RATE_LIMIT_MAX,
  PAIR_TTL_MS,
  resetPairingRateLimit,
  sanitizeSessionLabel,
  WEB_SESSION_TTL_MS,
} from "../src/pairing.ts";
import type { Speech } from "../src/speech.ts";
import { Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";
import type { Agent } from "./node-worker.ts";

const ORIGIN = "https://cloud-agents.demo.workers.dev";
const HTTP_ORIGIN = "http://localhost:8788";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return fake<Env>({
    OWNER: "ada",
    TIME_ZONE: "UTC",
    API_TOKEN: "bootstrap-secret-token",
    DOMAIN: "",
    PORTAL_DOMAIN: "",
    WORKER_ORIGIN: "",
    ACCESS_TEAM_DOMAIN: "",
    ACCESS_AUD: "",
    ACCESS_EMAILS: "",
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html><html><body>app</body></html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    },
    ...overrides,
  });
}

const ctx = fake<ExecutionContext>({});

function setup(env = makeEnv()) {
  const dirState = nodeState("directory");
  const directory = new Directory(dirState, env);
  const controlState = nodeState("control");
  const control = new Control(controlState, env);
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockReturnValue(control);
  objects.Agent.getByName.mockReturnValue(
    fake<Agent>({
      start: vi.fn(async () => ({ operationId: "op1" })),
      deliver: vi.fn(async () => ({ operationId: "op2" })),
      timelineSnapshot: vi.fn(async () => ({ type: "snapshot", entries: [] })),
    }),
  );
  return { env, directory, dirState, control, controlState };
}

function extractCookieValue(setCookie: string | null, expectedName: string): string {
  expect(setCookie).toBeTruthy();
  const match = new RegExp(`^${expectedName}=([^;]+);`).exec(setCookie ?? "");
  expect(match?.[1]).toBeTruthy();
  return match?.[1] ?? "";
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  resetPairingRateLimit();
});

describe("browser & phone pairing cookie auth", () => {
  it("mints single-use pairing links and backup codes, storing only hashes", async () => {
    const { env, dirState } = setup();
    const minted = await worker.fetch(
      new Request(`${ORIGIN}/pair`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ label: "Ada iPhone" }),
      }),
      env,
      ctx,
    );
    expect(minted.status).toBe(201);
    const body = await minted.json<{
      id: string;
      owner: string;
      pairUrl: string;
      backupCode: string;
      expiresAt: number;
    }>();
    expect(body.owner).toBe("ada");
    expect(body.pairUrl.startsWith(`${ORIGIN}/pair#`)).toBe(true);
    const token = body.pairUrl.split("#")[1] ?? "";
    expect(token.length).toBe(64);
    expect(normalizeBackupCode(body.backupCode)).toHaveLength(8);
    expect(body.expiresAt).toBeGreaterThan(Date.now());

    // Verify raw token and backup code are never stored in SQLite.
    const rows = dirState.storage.sql
      .exec<{ token_hash: string; code_hash: string }>(
        "SELECT token_hash, code_hash FROM pairing_codes",
      )
      .toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).not.toBe(token);
    expect(rows[0]?.code_hash).not.toContain(body.backupCode.replace("-", ""));
  });

  it("redeems pairing token for a Secure HttpOnly __Host-ca_session cookie and rejects replay", async () => {
    const { env, dirState } = setup();
    const minted = await (
      await worker.fetch(
        new Request(`${ORIGIN}/pair`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ pairUrl: string; backupCode: string }>();
    const token = minted.pairUrl.split("#")[1] ?? "";

    const redeemed = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1",
        },
        body: JSON.stringify({ token }),
      }),
      env,
      ctx,
    );
    expect(redeemed.status).toBe(200);
    const setCookie = redeemed.headers.get("set-cookie");
    expect(setCookie).toContain("__Host-ca_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    const cookieVal = extractCookieValue(setCookie, "__Host-ca_session");

    // Raw session token is not stored in SQLite.
    const sessionRows = dirState.storage.sql
      .exec<{ token_hash: string }>("SELECT token_hash FROM web_sessions")
      .toArray();
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0]?.token_hash).not.toBe(cookieVal);

    // Cookie authenticates the web page and /api/whoami, but NOT token-only endpoints.
    const page = await worker.fetch(
      new Request(`${ORIGIN}/`, { headers: { cookie: `__Host-ca_session=${cookieVal}` } }),
      env,
      ctx,
    );
    expect(page.status).toBe(200);

    const whoami = await worker.fetch(
      new Request(`${ORIGIN}/api/whoami`, {
        headers: { cookie: `__Host-ca_session=${cookieVal}` },
      }),
      env,
      ctx,
    );
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toMatchObject({ owner: "ada", role: "admin", authMode: "session" });

    const forbiddenTokens = await worker.fetch(
      new Request(`${ORIGIN}/api/tokens`, {
        headers: { cookie: `__Host-ca_session=${cookieVal}` },
      }),
      env,
      ctx,
    );
    expect(forbiddenTokens.status).toBe(403);

    // Replay of the same token OR its backup code fails.
    const replayToken = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      }),
      env,
      ctx,
    );
    expect(replayToken.status).toBe(401);

    const replayCode = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ backupCode: minted.backupCode }),
      }),
      env,
      ctx,
    );
    expect(replayCode.status).toBe(401);
  });

  it("redeems 8-char backup code (case/hyphen-insensitive) and uses ca_session on HTTP localhost", async () => {
    const { env } = setup();
    const minted = await (
      await worker.fetch(
        new Request(`${HTTP_ORIGIN}/pair`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ backupCode: string }>();

    const messyCode = `  ${minted.backupCode.toLowerCase().replace("-", " ")}  `;
    const redeemed = await worker.fetch(
      new Request(`${HTTP_ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: HTTP_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ backupCode: messyCode }),
      }),
      env,
      ctx,
    );
    expect(redeemed.status).toBe(200);
    const setCookie = redeemed.headers.get("set-cookie");
    expect(setCookie).toContain("ca_session=");
    expect(setCookie).not.toContain("__Host-ca_session=");
    expect(setCookie).not.toContain("; Secure");
    const cookieVal = extractCookieValue(setCookie, "ca_session");

    const whoami = await worker.fetch(
      new Request(`${HTTP_ORIGIN}/api/whoami`, {
        headers: { cookie: `ca_session=${cookieVal}` },
      }),
      env,
      ctx,
    );
    expect(whoami.status).toBe(200);
  });

  it("rejects expired pairing codes, expired sessions, and locks backup codes after 5 bad guesses", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
    const { env } = setup();

    // Test expiry of pairing code.
    const first = await (
      await worker.fetch(
        new Request(`${ORIGIN}/pair`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ pairUrl: string }>();
    vi.advanceTimersByTime(PAIR_TTL_MS + 1);
    const expired = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token: first.pairUrl.split("#")[1] }),
      }),
      env,
      ctx,
    );
    expect(expired.status).toBe(401);
    expect((await expired.json<{ error: string }>()).error).toContain("expired");

    // Test brute-force lockout on backup code (same 2-char prefix).
    const second = await (
      await worker.fetch(
        new Request(`${ORIGIN}/pair`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ backupCode: string; pairUrl: string }>();
    const prefix = second.backupCode.slice(0, 2);
    const wrongSamePrefix = `${prefix}00-${second.backupCode.endsWith("0") ? "0001" : "0000"}`;
    for (let i = 0; i < PAIR_MAX_ATTEMPTS; i++) {
      const wrong = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ backupCode: wrongSamePrefix }),
        }),
        env,
        ctx,
      );
      expect(wrong.status).toBe(401);
    }
    const locked = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ backupCode: second.backupCode }),
      }),
      env,
      ctx,
    );
    expect(locked.status).toBe(401);
    expect((await locked.json<{ error: string }>()).error).toContain("Too many");

    // Test session expiry.
    const third = await (
      await worker.fetch(
        new Request(`${ORIGIN}/pair`, {
          method: "POST",
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ pairUrl: string }>();
    const redeemed = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token: third.pairUrl.split("#")[1] }),
      }),
      env,
      ctx,
    );
    const cookieVal = extractCookieValue(redeemed.headers.get("set-cookie"), "__Host-ca_session");
    vi.advanceTimersByTime(WEB_SESSION_TTL_MS + 1);
    const afterExpiry = await worker.fetch(
      new Request(`${ORIGIN}/api/whoami`, {
        headers: { cookie: `__Host-ca_session=${cookieVal}` },
      }),
      env,
      ctx,
    );
    expect(afterExpiry.status).toBe(401);
  });

  it("supports session listing, single revocation, revoke-all, and POST /api/logout", async () => {
    const { env } = setup();
    const pairAndRedeem = async () => {
      const minted = await (
        await worker.fetch(
          new Request(`${ORIGIN}/pair`, {
            method: "POST",
            headers: { authorization: `Bearer ${env.API_TOKEN}` },
          }),
          env,
          ctx,
        )
      ).json<{ pairUrl: string }>();
      const res = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: { origin: ORIGIN, "content-type": "application/json" },
          body: JSON.stringify({ token: minted.pairUrl.split("#")[1] }),
        }),
        env,
        ctx,
      );
      const body = await res.json<{ id: string }>();
      return {
        id: body.id,
        cookie: extractCookieValue(res.headers.get("set-cookie"), "__Host-ca_session"),
      };
    };

    const s1 = await pairAndRedeem();
    const s2 = await pairAndRedeem();
    const s3 = await pairAndRedeem();

    const listed = await (
      await worker.fetch(
        new Request(`${ORIGIN}/sessions`, {
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<Array<{ id: string; owner: string; revokedAt?: number }>>();
    expect(listed).toHaveLength(3);
    expect(JSON.stringify(listed)).not.toContain(s1.cookie);

    // Revoke s1 individually.
    const revokedOne = await worker.fetch(
      new Request(`${ORIGIN}/sessions/${s1.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${env.API_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(revokedOne.status).toBe(200);
    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/api/whoami`, {
            headers: { cookie: `__Host-ca_session=${s1.cookie}` },
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/api/whoami`, {
            headers: { cookie: `__Host-ca_session=${s2.cookie}` },
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(200);

    // Logout s2 via POST /api/logout.
    const logout = await worker.fetch(
      new Request(`${ORIGIN}/api/logout`, {
        method: "POST",
        headers: { origin: ORIGIN, cookie: `__Host-ca_session=${s2.cookie}` },
      }),
      env,
      ctx,
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/api/whoami`, {
            headers: { cookie: `__Host-ca_session=${s2.cookie}` },
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(401);

    // Revoke all remaining sessions (s3).
    const revokeAll = await worker.fetch(
      new Request(`${ORIGIN}/sessions`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${env.API_TOKEN}` },
      }),
      env,
      ctx,
    );
    expect(revokeAll.status).toBe(200);
    expect(await revokeAll.json()).toEqual({ owner: "ada", revoked: 1 });
    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/api/whoami`, {
            headers: { cookie: `__Host-ca_session=${s3.cookie}` },
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(401);
  });

  it("disables pairing and ignores session cookies when Cloudflare Access is configured", async () => {
    const { directory } = setup();
    const created = directory.createPairingCode("ada", "before-access");
    expect(created).toBeDefined();
    const redeemed = directory.redeemPairingCode({ token: created?.token });
    expect(redeemed.ok).toBe(true);
    const sessionToken = redeemed.ok ? redeemed.token : "";

    const accessEnv = makeEnv({
      ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      ACCESS_AUD: "aud-123",
      ACCESS_EMAILS: "ada@example.com",
    });

    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/pair`, {
            method: "POST",
            headers: { authorization: `Bearer ${accessEnv.API_TOKEN}` },
          }),
          accessEnv,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect((await worker.fetch(new Request(`${ORIGIN}/pair`), accessEnv, ctx)).status).toBe(403);
    expect(
      (
        await worker.fetch(
          new Request(`${ORIGIN}/auth/session`, {
            method: "POST",
            headers: { origin: ORIGIN, "content-type": "application/json" },
            body: JSON.stringify({ token: "anything" }),
          }),
          accessEnv,
          ctx,
        )
      ).status,
    ).toBe(403);

    // Existing browser cookie is refused once Access is enabled.
    const withCookie = await worker.fetch(
      new Request(`${ORIGIN}/api/whoami`, {
        headers: { cookie: `__Host-ca_session=${sessionToken}` },
      }),
      accessEnv,
      ctx,
    );
    expect(withCookie.status).toBe(401);

    // Unauthenticated browser GET / returns JSON 401 (not the pairing sign-in page) when Access is enabled.
    const rootHtml = await worker.fetch(
      new Request(`${ORIGIN}/`, { headers: { accept: "text/html" } }),
      accessEnv,
      ctx,
    );
    expect(rootHtml.status).toBe(401);
    expect(rootHtml.headers.get("content-type")).toContain("application/json");
  });

  it("shows a clean HTML sign-in page to browsers on unauthenticated GET / while returning JSON 401 to API clients", async () => {
    const { env } = setup();
    const browserGet = await worker.fetch(
      new Request(`${ORIGIN}/`, {
        headers: { accept: "text/html,application/xhtml+xml" },
      }),
      env,
      ctx,
    );
    expect(browserGet.status).toBe(401);
    expect(browserGet.headers.get("content-type")).toContain("text/html");
    expect(browserGet.headers.get("content-security-policy")).toContain("script-src 'sha256-");
    const html = await browserGet.text();
    expect(html).toContain("Sign in to cloud-agents");
    expect(html).toContain("Pairing code");

    const pairGet = await worker.fetch(new Request(`${ORIGIN}/pair`), env, ctx);
    expect(pairGet.status).toBe(200);
    const pairHtml = await pairGet.text();
    expect(pairHtml).toContain("Pair this device");
    expect(pairHtml).toContain("ada");

    const apiGet = await worker.fetch(new Request(`${ORIGIN}/`), env, ctx);
    expect(apiGet.status).toBe(401);
    expect(apiGet.headers.get("content-type")).toContain("application/json");
    expect(await apiGet.json()).toEqual({ error: "unauthorised" });
  });

  it("M7: scopes backup-code lockout to 2-char prefix, ignores malformed codes, and rate-limits bursts per IP", async () => {
    const { env, directory, dirState } = setup();
    directory.upsertUser({ owner: "bob", role: "member", displayName: "Bob" });

    const adaCode = directory.createPairingCode("ada", "Ada Phone");
    const bobCode = directory.createPairingCode("bob", "Bob Phone");
    expect(adaCode).toBeDefined();
    expect(bobCode).toBeDefined();
    const adaPrefix = adaCode!.backupCode.slice(0, 2);
    const bobPrefix = bobCode!.backupCode.slice(0, 2);

    // (a) Malformed codes do not increment attempts on any active code.
    for (let i = 0; i < PAIR_MAX_ATTEMPTS + 2; i++) {
      const res = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            "cf-connecting-ip": "198.51.100.1",
          },
          body: JSON.stringify({ backupCode: "x" }),
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(401);
    }
    const attemptsAfterMalformed = dirState.storage.sql
      .exec<{ attempts: number }>("SELECT attempts FROM pairing_codes")
      .toArray();
    expect(attemptsAfterMalformed.every((r) => r.attempts === 0)).toBe(true);

    // (b) 5 wrong well-formed codes with a different prefix do NOT lock Ada's or Bob's codes.
    const otherPrefix =
      adaPrefix !== "ZZ" && bobPrefix !== "ZZ"
        ? "ZZ"
        : adaPrefix !== "YY" && bobPrefix !== "YY"
          ? "YY"
          : "XX";
    for (let i = 0; i < PAIR_MAX_ATTEMPTS; i++) {
      const res = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            "cf-connecting-ip": "198.51.100.2",
          },
          body: JSON.stringify({ backupCode: `${otherPrefix}00-0000` }),
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(401);
    }

    // Legacy row with code_prefix IS NULL is not locked by unrelated guesses and still redeems.
    dirState.storage.sql.exec(
      "UPDATE pairing_codes SET code_prefix = NULL WHERE id = ?",
      bobCode!.id,
    );
    const bobRedeem = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.3",
        },
        body: JSON.stringify({ backupCode: bobCode!.backupCode }),
      }),
      env,
      ctx,
    );
    expect(bobRedeem.status).toBe(200);

    // Ada's code is still un-locked too, and 5 wrong guesses sharing Ada's prefix DO lock it.
    const wrongAdaPrefix = `${adaPrefix}00-${adaCode!.backupCode.endsWith("0") ? "0001" : "0000"}`;
    for (let i = 0; i < PAIR_MAX_ATTEMPTS; i++) {
      const res = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            "cf-connecting-ip": "198.51.100.4",
          },
          body: JSON.stringify({ backupCode: wrongAdaPrefix }),
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(401);
    }
    const adaLocked = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.5",
        },
        body: JSON.stringify({ backupCode: adaCode!.backupCode }),
      }),
      env,
      ctx,
    );
    expect(adaLocked.status).toBe(401);
    expect((await adaLocked.json<{ error: string }>()).error).toContain("Too many");

    // (d) Per-IP rate limit returns 429 with Retry-After on burst attempts.
    for (let i = 0; i < PAIR_RATE_LIMIT_MAX; i++) {
      const res = await worker.fetch(
        new Request(`${ORIGIN}/auth/session`, {
          method: "POST",
          headers: {
            origin: ORIGIN,
            "content-type": "application/json",
            "cf-connecting-ip": "203.0.113.9",
          },
          body: JSON.stringify({ backupCode: "x" }),
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(401);
    }
    const rateLimited = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "content-type": "application/json",
          "cf-connecting-ip": "203.0.113.9",
        },
        body: JSON.stringify({ backupCode: "x" }),
      }),
      env,
      ctx,
    );
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });

  it("L5 & L7: requires same-origin Origin or Sec-Fetch-Site on POST /auth/session and sanitizes session labels", async () => {
    const { env, directory } = setup();
    const created = directory.createPairingCode("ada", "\u001b[31mRed\u001b[0m\r\nPhone\u0007");
    expect(created).toBeDefined();

    // Missing both Origin and Sec-Fetch-Site is rejected.
    const noHeaders = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: created!.token }),
      }),
      env,
      ctx,
    );
    expect(noHeaders.status).toBe(403);

    // Cross-site Sec-Fetch-Site is rejected.
    const crossSite = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          "sec-fetch-site": "cross-site",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: created!.token }),
      }),
      env,
      ctx,
    );
    expect(crossSite.status).toBe(403);

    // Sec-Fetch-Site: same-origin (without Origin) is allowed and label is sanitized.
    const sameOrigin = await worker.fetch(
      new Request(`${ORIGIN}/auth/session`, {
        method: "POST",
        headers: {
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token: created!.token,
          label: "\u001b[2J\u001b[HMy\tClean\nDevice\u007f",
        }),
      }),
      env,
      ctx,
    );
    expect(sameOrigin.status).toBe(200);
    const sessions = directory.listWebSessions("ada");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.label).toBe("MyCleanDevice");
    expect(sanitizeSessionLabel("\u001b]0;title\u0007Safe\r\n")).toBe("Safe");
  });

  it("M1: passes x-web-session-id to terminal/machine/voice sockets, deletes session push devices on revoke, and invalidates portal cookies", async () => {
    const portalEnv = makeEnv({
      DOMAIN: "cloud-agents.demo.workers.dev",
      PORTAL_DOMAIN: "portals.demo.workers.dev",
    });
    const { directory, control, controlState } = setup(portalEnv);
    control.putCredential("ada", "xai", { type: "api_key", key: "xai-test" });

    const agentFetch = vi.fn(async (_req: Request) => new Response("ok", { status: 200 }));
    const speechFetch = vi.fn(async (_req: Request) => new Response("ok", { status: 200 }));
    objects.Agent.getByName.mockReturnValue(
      fake<Agent>({
        start: vi.fn(async () => ({ operationId: "op1" })),
        fetch: agentFetch,
      }),
    );
    objects.Speech.getByName.mockReturnValue(
      fake<Speech>({
        fetch: speechFetch,
      }),
    );

    const createdAgent = await (
      await worker.fetch(
        new Request(`${ORIGIN}/agents`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${portalEnv.API_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ task: "test" }),
        }),
        portalEnv,
        ctx,
      )
    ).json<{ id: string }>();
    const agentId = createdAgent.id;
    control.setPortals("ada", agentId, [{ port: 3000, title: "App", path: "/" }]);

    const c1 = directory.createPairingCode("ada", "Session 1");
    const r1 = directory.redeemPairingCode({ token: c1!.token });
    expect(r1.ok).toBe(true);
    const s1 = r1.ok ? r1 : undefined;
    const c2 = directory.createPairingCode("ada", "Session 2");
    const r2 = directory.redeemPairingCode({ token: c2!.token });
    expect(r2.ok).toBe(true);
    const s2 = r2.ok ? r2 : undefined;

    // Terminal & voice room upgrades pass x-web-session-id for web session auth, not for Bearer auth.
    await worker.fetch(
      new Request(`${ORIGIN}/api/agents/${agentId}/terminal?cols=80&rows=24`, {
        headers: {
          origin: ORIGIN,
          upgrade: "websocket",
          cookie: `__Host-ca_session=${s1!.token}`,
        },
      }),
      portalEnv,
      ctx,
    );
    expect(agentFetch).toHaveBeenCalledTimes(1);
    expect(agentFetch.mock.calls[0]?.[0].headers.get("x-web-session-id")).toBe(s1!.session.id);

    await worker.fetch(
      new Request(`${ORIGIN}/api/agents/${agentId}/voice/room`, {
        headers: {
          origin: ORIGIN,
          upgrade: "websocket",
          cookie: `__Host-ca_session=${s1!.token}`,
        },
      }),
      portalEnv,
      ctx,
    );
    expect(speechFetch).toHaveBeenCalledTimes(1);
    expect(speechFetch.mock.calls[0]?.[0].headers.get("x-web-session-id")).toBe(s1!.session.id);

    // Bearer auth does NOT attach x-web-session-id.
    await worker.fetch(
      new Request(`${ORIGIN}/agents/${agentId}/voice/room`, {
        headers: {
          upgrade: "websocket",
          authorization: `Bearer ${portalEnv.API_TOKEN}`,
        },
      }),
      portalEnv,
      ctx,
    );
    expect(speechFetch.mock.calls[1]?.[0].headers.get("x-web-session-id")).toBeNull();

    // Portal cookie issued from web session works while active, fails immediately when revoked.
    const portalRedirect = await worker.fetch(
      new Request(`${ORIGIN}/portal/${agentId}/3000?to=/`, {
        headers: { cookie: `__Host-ca_session=${s1!.token}` },
      }),
      portalEnv,
      ctx,
    );
    expect(portalRedirect.status).toBe(303);
    const ticketUrl = portalRedirect.headers.get("location") ?? "";
    expect(ticketUrl).toContain("signin.portals.demo.workers.dev");

    const traded = await worker.fetch(new Request(ticketUrl), portalEnv, ctx);
    expect(traded.status).toBe(303);
    const portalCookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(portalCookie).toContain(`__Secure-portal-${agentId}-3000=`);

    const portalOk = await worker.fetch(
      new Request(`https://${agentId}-3000.portals.demo.workers.dev/`, {
        headers: { cookie: portalCookie },
      }),
      portalEnv,
      ctx,
    );
    expect(portalOk.status).toBe(200);

    // Seed push subscriptions: one for s1, one for s2, one unbound (Bearer/Access).
    controlState.storage.sql.exec(
      `INSERT INTO push_devices (owner, endpoint, p256dh, auth, created_at, until, session_id)
       VALUES ('ada', 'https://push.example/s1', 'k1', 'a1', 1, NULL, ?),
              ('ada', 'https://push.example/s2', 'k2', 'a2', 1, NULL, ?),
              ('ada', 'https://push.example/bearer', 'k3', 'a3', 1, NULL, NULL)`,
      s1!.session.id,
      s2!.session.id,
    );

    // Revoke s1 -> s1's push device is deleted, s2 and bearer remain; s1's portal cookie is rejected.
    const delOne = await worker.fetch(
      new Request(`${ORIGIN}/sessions/${s1!.session.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${portalEnv.API_TOKEN}` },
      }),
      portalEnv,
      ctx,
    );
    expect(delOne.status).toBe(200);
    expect(control.hasPushDevice("https://push.example/s1")).toBe(false);
    expect(control.hasPushDevice("https://push.example/s2")).toBe(true);
    expect(control.hasPushDevice("https://push.example/bearer")).toBe(true);

    const portalAfterRevoke = await worker.fetch(
      new Request(`https://${agentId}-3000.portals.demo.workers.dev/`, {
        headers: { cookie: portalCookie },
      }),
      portalEnv,
      ctx,
    );
    expect(portalAfterRevoke.status).toBe(401);

    // Ticket minted for s1 also fails once s1 is revoked.
    const ticketAfterRevoke = await worker.fetch(new Request(ticketUrl), portalEnv, ctx);
    expect(ticketAfterRevoke.status).toBe(403);

    // Revoke-all removes s2's push device while preserving the Bearer/Access push device.
    const delAll = await worker.fetch(
      new Request(`${ORIGIN}/sessions`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${portalEnv.API_TOKEN}` },
      }),
      portalEnv,
      ctx,
    );
    expect(delAll.status).toBe(200);
    expect(control.hasPushDevice("https://push.example/s2")).toBe(false);
    expect(control.hasPushDevice("https://push.example/bearer")).toBe(true);
  });
});

const offeredBy = async (id: string) =>
  modelOptions(new Set([id]), undefined, await modelProviders([id]));

describe("dynamic default model fallback and 0-model handling", () => {
  it("falls back to the first configured provider default model and returns undefined when 0 models exist", async () => {
    expect(defaultModelOf([])).toBeUndefined();
    expect(defaultModelOf(await offeredBy("anthropic"))?.model).toBe("anthropic/claude-opus-5-5");
    expect(defaultModelOf(await offeredBy("openai-codex"))?.model).toBe(
      "openai-codex/gpt-6.3-astra",
    );
    expect(defaultModelOf(await offeredBy("xai"))?.model).toBe("xai/grok-4.7");
  });

  it("uses dynamic default model on POST /agents and returns actionable 400 when 0 providers are configured", async () => {
    const { env, control } = setup();

    // 0 configured providers -> GET /models default is empty and POST /agents returns actionable 400.
    const emptyModels = await (
      await worker.fetch(
        new Request(`${ORIGIN}/models`, {
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ default: { model: string }; models: Array<unknown> }>();
    expect(emptyModels.models).toEqual([]);
    expect(emptyModels.default.model).toBe("");

    const zeroStart = await worker.fetch(
      new Request(`${ORIGIN}/agents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ task: "Say hi" }),
      }),
      env,
      ctx,
    );
    expect(zeroStart.status).toBe(400);
    expect(await zeroStart.json()).toEqual({ error: NO_MODELS_CONFIGURED });

    const zeroSaid = await worker.fetch(
      new Request(`${ORIGIN}/said`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ key: "k1", text: "Hello" }),
      }),
      env,
      ctx,
    );
    expect(zeroSaid.status).toBe(400);
    expect(await zeroSaid.json()).toEqual({ error: NO_MODELS_CONFIGURED });

    // Configure only xAI -> POST /agents without model automatically uses xai/grok-4.7.
    control.putCredential("ada", "xai", { type: "api_key", key: "xai-test" });
    const xaiModels = await (
      await worker.fetch(
        new Request(`${ORIGIN}/models`, {
          headers: { authorization: `Bearer ${env.API_TOKEN}` },
        }),
        env,
        ctx,
      )
    ).json<{ default: { model: string }; models: Array<{ id: string }> }>();
    expect(xaiModels.default.model).toBe("xai/grok-4.7");

    const started = await worker.fetch(
      new Request(`${ORIGIN}/agents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ task: "Say hi" }),
      }),
      env,
      ctx,
    );
    expect(started.status).toBe(201);
    expect(await started.json()).toMatchObject({ model: "xai/grok-4.7" });
  });
});

describe("QR encoder and pair CLI", () => {
  it("encodes pairing URLs into valid square QR matrices with finder patterns and valid Reed-Solomon ECC", () => {
    const sample = "https://cloud-agents.demo.workers.dev/pair#" + "a".repeat(64);
    const matrix = encodeQrMatrix(sample);
    expect(matrix.length).toBe(41); // Version 6 (107 bytes <= 134 capacity)
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    // Top-left finder pattern center (3x3 dark block at rows 2..4, cols 2..4).
    for (let r = 2; r <= 4; r++) {
      for (let c = 2; c <= 4; c++) {
        expect(matrix[r]?.[c]).toBe(true);
      }
    }
    const rendered = renderQrTerminal(sample);
    expect(rendered.split("\n").length).toBeGreaterThan(15);
    expect(rendered).toMatch(/[█▀▄]/);

    // Reed-Solomon check: appending remainder to data produces zero remainder.
    const data = new Uint8Array([0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec]);
    const ec = rsRemainder(data, 7);
    const combined = new Uint8Array(data.length + ec.length);
    combined.set(data, 0);
    combined.set(ec, data.length);
    expect(Array.from(rsRemainder(combined, 7))).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("runs pair --qr, pair --revoke-all, and sessions commands cleanly", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const apiObject = async (method: string, path: string, body?: unknown): Promise<JsonObject> => {
      calls.push({ method, path, body });
      if (method === "POST" && path === "/pair") {
        return {
          id: "p1",
          owner: "ada",
          pairUrl: `${ORIGIN}/pair#${"b".repeat(64)}`,
          backupCode: "ABCD-EFGH",
          expiresAt: Date.now() + PAIR_TTL_MS,
        };
      }
      if (method === "DELETE" && path === "/sessions") {
        return { owner: "ada", revoked: 2 };
      }
      return { ok: true };
    };
    const apiArray = async (method: string, path: string) => {
      calls.push({ method, path });
      return [
        {
          id: "s1",
          owner: "ada",
          label: "iPhone Safari",
          createdAt: Date.now() - 1000,
          expiresAt: Date.now() + 10_000,
        },
      ];
    };

    await runPair(["--qr"], { apiObject });
    expect(calls[0]).toEqual({ method: "POST", path: "/pair", body: {} });
    const printed = log.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(printed).toContain("ABCD-EFGH");
    expect(printed).toContain(`${ORIGIN}/pair#`);
    expect(printed).toMatch(/[█▀▄]/);

    log.mockClear();
    await runPair(["--revoke-all"], { apiObject });
    expect(calls[1]).toEqual({ method: "DELETE", path: "/sessions", body: undefined });
    expect(log.mock.calls.map((a) => a.join(" ")).join("\n")).toContain(
      "Revoked 2 browser sessions",
    );

    log.mockClear();
    await runSessions(["ls"], {
      apiObject,
      apiArray: async (method, path) => {
        const rows = await apiArray(method, path);
        return [
          ...rows,
          {
            id: "s2",
            owner: "ada",
            label: "\u001b[31mEvil\u001b[0m\r\nLabel\u0007",
            createdAt: Date.now() - 1000,
            expiresAt: Date.now() + 10_000,
          },
        ];
      },
    });
    const sessionLines = log.mock.calls.map((a) => a.join(" ")).join("\n");
    expect(sessionLines).toContain("iPhone Safari");
    expect(sessionLines).toContain("EvilLabel");
    expect(sessionLines).not.toContain("\u001b");
    log.mockRestore();
  });
});
