import { createHash } from "node:crypto";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { AuthPrincipal } from "./auth";
import { formatError, tryParseJsonObject } from "./parse";
import { missingMethod } from "./session-queries";
import { pairingPage } from "./sign-in-page";

// agent-default (not a user rule): 2026-12-30 — single-use browser/phone pairing code lifetime.
export const PAIR_TTL_MS = 10 * 60 * 1000;
// agent-default (not a user rule): 2026-12-30 — wrong 8-char backup codes before locking active codes.
export const PAIR_MAX_ATTEMPTS = 5;
// agent-default (not a user rule): 2026-12-30 — paired browser session cookie lifetime.
export const WEB_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const WEB_SESSION_TTL_SECONDS = Math.floor(WEB_SESSION_TTL_MS / 1000);
// agent-default (not a user rule): 2026-12-31 — per-IP burst cap on POST /auth/session.
export const PAIR_RATE_LIMIT_MAX = 10;
// agent-default (not a user rule): 2026-12-31 — rolling window for POST /auth/session per-IP rate limit.
export const PAIR_RATE_LIMIT_WINDOW_MS = 60_000;

const pairAttemptsByIp = new Map<string, Array<number>>();

/** Clears the in-memory pairing rate-limit table (for tests). */
export function resetPairingRateLimit(): void {
  pairAttemptsByIp.clear();
}

function checkPairingRateLimit(request: Request, now = Date.now()): number | undefined {
  const ip =
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const cutoff = now - PAIR_RATE_LIMIT_WINDOW_MS;
  if (pairAttemptsByIp.size > 1000) {
    for (const [key, times] of pairAttemptsByIp) {
      const latest = times.at(-1);
      if (latest === undefined || latest <= cutoff) {
        pairAttemptsByIp.delete(key);
      }
    }
  }
  const existing = pairAttemptsByIp.get(ip) ?? [];
  const recent = existing.filter((t) => t > cutoff);
  if (recent.length >= PAIR_RATE_LIMIT_MAX) {
    pairAttemptsByIp.set(ip, recent);
    const oldest = recent[0] ?? now;
    return Math.max(1, Math.ceil((oldest + PAIR_RATE_LIMIT_WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  pairAttemptsByIp.set(ip, recent);
  return undefined;
}

const ANSI_ESCAPE =
  // oxlint-disable-next-line no-control-regex -- intentionally stripping terminal escape sequences.
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
// oxlint-disable-next-line no-control-regex -- intentionally stripping ASCII control characters.
const ASCII_CONTROL = /[\u0000-\u001f\u007f]+/g;

/** Strips ANSI escape sequences and ASCII control characters from a session label. */
export function sanitizeSessionLabel(raw: string | undefined, fallback = "browser"): string {
  if (raw === undefined) {
    return fallback;
  }
  const cleaned = raw
    .replaceAll(ANSI_ESCAPE, "")
    .replaceAll(ASCII_CONTROL, "")
    .trim()
    .slice(0, 120);
  return cleaned === "" ? fallback : cleaned;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const VALID_BACKUP_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const HTTPS_SESSION_COOKIE = "__Host-ca_session";
const HTTP_SESSION_COOKIE = "ca_session";

export type CreatedPairingResult = {
  id: string;
  owner: string;
  token: string;
  backupCode: string;
  createdAt: number;
  expiresAt: number;
};

export type WebSessionRecord = {
  id: string;
  owner: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
};

export type RedeemPairingResult =
  | {
      ok: true;
      session: WebSessionRecord;
      token: string;
    }
  | {
      ok: false;
      error: string;
    };

export type ResolvedWebSession = AuthPrincipal & {
  sessionId: string;
  sessionExpiresAt: number;
};

/** Whether Cloudflare Access is configured as the deployment's web gate. */
export function isAccessConfigured(
  env: Partial<Pick<Env, "ACCESS_TEAM_DOMAIN" | "ACCESS_AUD">>,
): boolean {
  return (env.ACCESS_TEAM_DOMAIN ?? "").trim() !== "" && (env.ACCESS_AUD ?? "").trim() !== "";
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** High-entropy 256-bit hex pairing token carried in the URL fragment (`#<token>`). */
export function generatePairingToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** High-entropy 256-bit browser session cookie value. */
export function generateSessionToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 8-character Crockford Base32 backup code formatted as `XXXX-XXXX` for typing in standalone PWAs. */
export function generateBackupCode(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let raw = "";
  for (const byte of bytes) {
    raw += CROCKFORD[byte & 31] ?? "0";
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Normalizes a human-typed backup code to 8 uppercase Crockford characters, or undefined if malformed. */
export function normalizeBackupCode(raw: string): string | undefined {
  const stripped = raw
    .trim()
    .toUpperCase()
    .replaceAll(/[\s-]+/g, "");
  return VALID_BACKUP_CODE.test(stripped) ? stripped : undefined;
}

export function sessionCookieName(url: URL): string {
  return url.protocol === "https:" ? HTTPS_SESSION_COOKIE : HTTP_SESSION_COOKIE;
}

export function extractSessionCookie(request: Request, url: URL): string | undefined {
  const header = request.headers.get("cookie");
  if (header === null || header === "") {
    return undefined;
  }
  const wanted = sessionCookieName(url);
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at === -1) {
      continue;
    }
    const name = part.slice(0, at).trim();
    if (name === wanted) {
      const value = part.slice(at + 1).trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}

export function setSessionCookieHeader(
  url: URL,
  rawToken: string,
  maxAgeSeconds = WEB_SESSION_TTL_SECONDS,
): string {
  const name = sessionCookieName(url);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${name}=${rawToken}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookieHeader(url: URL): string {
  return setSessionCookieHeader(url, "", 0);
}

/** Short device label inferred from a browser's User-Agent for session listing. */
export function sessionLabelFromRequest(request: Request): string {
  const ua = request.headers.get("user-agent") ?? "";
  const device = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Macintosh|Mac OS X/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : undefined;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\/|CriOS\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : undefined;
  if (device !== undefined && browser !== undefined) {
    return `${device} ${browser}`;
  }
  return device ?? browser ?? "Browser";
}

/** Whether `request` looks like a browser opening a page rather than a JSON API client. */
export function wantsHtml(request: Request): boolean {
  if (request.method !== "GET") {
    return false;
  }
  if (request.headers.get("sec-fetch-mode") === "navigate") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

function noStoreJson(
  value: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(value, {
    status,
    headers: { "cache-control": "no-store", ...extraHeaders },
  });
}

type PairingDirectory = {
  createPairingCode(owner: string, label?: string): Promise<CreatedPairingResult | undefined>;
  redeemPairingCode(input: {
    token?: string;
    backupCode?: string;
    label?: string;
  }): Promise<RedeemPairingResult>;
  resolveWebSession(rawToken: string): Promise<ResolvedWebSession | undefined>;
  listWebSessions(owner?: string): Promise<Array<WebSessionRecord>>;
  revokeWebSession(
    id: string,
    actorOwner: string,
    isAdmin: boolean,
  ): Promise<WebSessionRecord | undefined>;
  revokeAllWebSessions(owner: string): Promise<number>;
};

const ACCESS_DISABLED_ERROR = "Browser pairing is disabled while Cloudflare Access is configured.";

/** Resolves a browser session cookie when Cloudflare Access is not configured. */
export async function signedInBySessionCookie(
  request: Request,
  env: Env,
  directory: PairingDirectory,
): Promise<AuthPrincipal | undefined> {
  if (isAccessConfigured(env)) {
    return undefined;
  }
  const url = new URL(request.url);
  const rawToken = extractSessionCookie(request, url);
  if (rawToken === undefined) {
    return undefined;
  }
  try {
    const resolved = await directory.resolveWebSession(rawToken);
    return resolved === undefined ? undefined : { ...resolved, authMode: "session" };
  } catch (error) {
    if (missingMethod(error, "resolveWebSession")) {
      return undefined;
    }
    throw error;
  }
}

/** Handles unauthenticated pairing redemption routes (`GET /pair` and `POST /auth/session`). */
export async function answerPublicPairing(
  request: Request,
  url: URL,
  env: Env,
  getDirectory: () => PairingDirectory,
): Promise<Response | undefined> {
  if (url.pathname === "/pair" && request.method === "GET") {
    if (isAccessConfigured(env)) {
      return noStoreJson({ error: ACCESS_DISABLED_ERROR }, 403);
    }
    return pairingPage("pair", 200, undefined, env.OWNER);
  }
  if (url.pathname !== "/auth/session") {
    return undefined;
  }
  if (request.method !== "POST") {
    return noStoreJson({ error: "method not allowed" }, 405);
  }
  if (isAccessConfigured(env)) {
    return noStoreJson({ error: ACCESS_DISABLED_ERROR }, 403);
  }
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const hasValidOrigin = origin === url.origin;
  const hasSameOriginFetchSite = fetchSite === "same-origin";
  if (
    (origin !== null && !hasValidOrigin) ||
    (fetchSite !== null && !hasSameOriginFetchSite) ||
    (!hasValidOrigin && !hasSameOriginFetchSite)
  ) {
    return noStoreJson({ error: "sent from another site" }, 403);
  }
  const retryAfter = checkPairingRateLimit(request);
  if (retryAfter !== undefined) {
    return noStoreJson({ error: "Too many sign-in attempts. Wait a moment and try again." }, 429, {
      "retry-after": String(retryAfter),
    });
  }
  const contentType = request.headers.get("content-type") ?? "";
  let token: string | undefined;
  let backupCode: string | undefined;
  let label: string | undefined;
  let isForm = false;
  if (contentType.includes("application/x-www-form-urlencoded")) {
    isForm = true;
    const params = new URLSearchParams(await request.text());
    token = params.get("token") ?? undefined;
    backupCode = params.get("backupCode") ?? undefined;
    label = params.get("label") ?? undefined;
  } else {
    const body = tryParseJsonObject(await request.text());
    if (body === undefined) {
      return noStoreJson({ error: "Expected a JSON object." }, 400);
    }
    token = typeof body["token"] === "string" ? body["token"] : undefined;
    backupCode = typeof body["backupCode"] === "string" ? body["backupCode"] : undefined;
    label = typeof body["label"] === "string" ? body["label"] : undefined;
  }
  if (
    (token === undefined || token.trim() === "") &&
    (backupCode === undefined || backupCode.trim() === "")
  ) {
    return isForm
      ? pairingPage("sign-in", 400, "Enter your 8-character pairing code.", env.OWNER)
      : noStoreJson({ error: "Enter a pairing token or 8-character backup code." }, 400);
  }
  try {
    const cleanLabel = sanitizeSessionLabel(label, sessionLabelFromRequest(request));
    const redeemed = await getDirectory().redeemPairingCode({
      ...(token !== undefined && token.trim() !== "" && { token: token.trim() }),
      ...(backupCode !== undefined &&
        backupCode.trim() !== "" && { backupCode: backupCode.trim() }),
      label: cleanLabel,
    });
    if (!redeemed.ok) {
      return isForm
        ? pairingPage("sign-in", 401, redeemed.error, env.OWNER)
        : noStoreJson({ error: redeemed.error }, 401);
    }
    const cookie = setSessionCookieHeader(url, redeemed.token);
    if (isForm) {
      return new Response(null, {
        status: 303,
        headers: {
          location: "/",
          "set-cookie": cookie,
          "cache-control": "no-store",
        },
      });
    }
    return noStoreJson(
      {
        ok: true,
        id: redeemed.session.id,
        owner: redeemed.session.owner,
        expiresAt: redeemed.session.expiresAt,
      },
      200,
      { "set-cookie": cookie },
    );
  } catch (error) {
    return noStoreJson({ error: formatError(error) }, 500);
  }
}

/** Handles authenticated pairing & session management routes (`POST /pair`, `GET/DELETE /sessions`, `POST /logout`). */
export async function answerPairingApi(
  request: Request,
  url: URL,
  parts: ReadonlyArray<string>,
  principal: AuthPrincipal,
  env: Env,
  directory: PairingDirectory,
  readOptionalJson: () => Promise<JsonObject>,
  onRevokeSession?: (owner: string, sessionId?: string) => Promise<void>,
): Promise<Response | undefined> {
  const { owner } = principal;
  const isAdmin = principal.role === "admin";

  if (parts[0] === "pair" && parts.length === 1 && request.method === "POST") {
    if (isAccessConfigured(env)) {
      return noStoreJson({ error: ACCESS_DISABLED_ERROR }, 403);
    }
    const body = await readOptionalJson();
    const forOwner = body["owner"] ?? owner;
    const label = body["label"] ?? "browser";
    if (typeof forOwner !== "string" || forOwner.trim() === "" || typeof label !== "string") {
      return noStoreJson({ error: "Supply an owner id and a text label, or omit them." }, 400);
    }
    const targetOwner = forOwner.trim().toLowerCase();
    if (targetOwner !== owner && !isAdmin) {
      return noStoreJson({ error: "admin role required to pair another user" }, 403);
    }
    const created = await directory.createPairingCode(targetOwner, sanitizeSessionLabel(label));
    if (created === undefined) {
      return noStoreJson({ error: "no such active user" }, 404);
    }
    const origin = (env.DOMAIN ?? "") !== "" ? `https://${env.DOMAIN}` : url.origin;
    return noStoreJson(
      {
        id: created.id,
        owner: created.owner,
        pairUrl: `${origin}/pair#${created.token}`,
        backupCode: created.backupCode,
        expiresAt: created.expiresAt,
      },
      201,
    );
  }

  if (parts[0] === "logout" && parts.length === 1 && request.method === "POST") {
    if (principal.sessionId !== undefined) {
      await directory.revokeWebSession(principal.sessionId, owner, isAdmin);
      await onRevokeSession?.(owner, principal.sessionId);
    }
    return noStoreJson({ ok: true }, 200, { "set-cookie": clearSessionCookieHeader(url) });
  }

  if (parts[0] === "sessions") {
    if (request.method === "GET" && parts.length === 1) {
      const requestedOwner = url.searchParams.get("owner") ?? undefined;
      if (requestedOwner !== undefined && requestedOwner !== owner && !isAdmin) {
        return noStoreJson({ error: "admin role required to list another user's sessions" }, 403);
      }
      return noStoreJson(await directory.listWebSessions(isAdmin ? requestedOwner : owner));
    }
    if (request.method === "DELETE" && parts.length === 1) {
      const requestedOwner = url.searchParams.get("owner") ?? owner;
      if (requestedOwner !== owner && !isAdmin) {
        return noStoreJson({ error: "admin role required to revoke another user's sessions" }, 403);
      }
      const revoked = await directory.revokeAllWebSessions(requestedOwner);
      await onRevokeSession?.(requestedOwner);
      return noStoreJson({ owner: requestedOwner, revoked });
    }
    const sessionId = parts[1];
    if (request.method === "DELETE" && parts.length === 2 && sessionId !== undefined) {
      const revoked = await directory.revokeWebSession(sessionId, owner, isAdmin);
      if (revoked === undefined) {
        return noStoreJson({ error: "no such session" }, 404);
      }
      await onRevokeSession?.(revoked.owner, revoked.id);
      return noStoreJson(revoked);
    }
  }

  return undefined;
}
