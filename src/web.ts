import type { PortalPlace } from "./portals";

const PAGE = /^\/(?:$|new$|usage$|a\/[\w-]{1,100}(?:\/(?:changes|desktop|portal\/\d{1,5}))?$)/;
const FILE = /^\/(?:assets\/[\w.-]+|icon\.(?:png|svg)|manifest\.webmanifest)$/;
const PORTAL = /^\/portal\/([\w-]{1,100})\/(\d{1,5})$/;
const API = "/api";

const READS =
  /^\/(?:models|limits|usage-report|search|repositories|secrets|approvals|files\/[\w-]{1,100}|agents(?:\/[\w-]{1,100}(?:\/(?:stream|changes|files|usage|entries(?:\/\d+(?:\/images\/\d+)?)?))?)?)$/;
const WRITES =
  /^\/(?:files|approvals\/[\da-f]{64}|agents(?:\/[\w-]{1,100}\/(?:messages|settings|name|compact|abort|stop|archive|restore|seen|pin|desktop|watches|schedules|portals))?)$/;
const SOCKETS = /^\/agents\/[\w-]{1,100}\/desktop\/(?:stream|control)$/;

// agent-default (not a user rule): 2026-12-22 — only for built files, whose names change with their content.
const FILE_CACHE = "private, max-age=31536000, immutable";

const PAGE_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export type WebRequest =
  | { kind: "page" }
  | { kind: "file" }
  | { kind: "portal"; place: PortalPlace; path?: string }
  | { kind: "api"; url: URL };

/** What of the browser's page `url` asks for; undefined for the token API. */
export function webRequest(url: URL, hasPortals = false): WebRequest | undefined {
  if (!hasPortals && /\/portals?(?:\/|$)/.test(url.pathname)) {
    return undefined;
  }
  if (PAGE.test(url.pathname)) {
    return { kind: "page" };
  }
  if (FILE.test(url.pathname)) {
    return { kind: "file" };
  }
  const [, agent, port] = PORTAL.exec(url.pathname) ?? [];
  if (agent !== undefined) {
    const path = url.searchParams.get("to");
    const place = { agent, port: Number(port) };
    return path === null ? { kind: "portal", place } : { kind: "portal", place, path };
  }
  if (url.pathname.startsWith(`${API}/`)) {
    const inner = new URL(url);
    inner.pathname = url.pathname.slice(API.length);
    return { kind: "api", url: inner };
  }
  return undefined;
}

/**
 * Why the page's login may not make this call. It reaches agents and what they ask approval for, never users, tokens, credentials or connectors; of secrets it sees the names.
 * The browser sends the login by itself, so a change or a socket must also come from the page's own origin.
 */
export function webRefusal(request: Request, inner: URL): string | undefined {
  if (request.headers.get("upgrade") !== null) {
    if (request.method !== "GET" || !SOCKETS.test(inner.pathname)) {
      return "not available here";
    }
  } else if (request.method === "GET") {
    return READS.test(inner.pathname) ? undefined : "not available here";
  } else if (request.method !== "POST" || !WRITES.test(inner.pathname)) {
    return "not available here";
  }
  return request.headers.get("origin") === inner.origin ? undefined : "sent from another site";
}

/**
 * `response` from the assets, with the page's own headers. The assets answer a missing file with the page itself, as
 * happens while a deploy rolls out; kept under a script's address, that would break the page until its cache expires.
 * It may show the portals under `portalDomain`.
 */
export function assetAnswer(
  response: Response,
  kind: "page" | "file",
  hashed = false,
  portalDomain = "",
): Response {
  const isPage = response.headers.get("content-type")?.startsWith("text/html") === true;
  if (kind === "file" && (!response.ok || isPage)) {
    return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) {
    headers.set(name, value);
  }
  if (portalDomain !== "") {
    headers.set(
      "content-security-policy",
      `${PAGE_HEADERS["content-security-policy"]}; frame-src https://*.${portalDomain}`,
    );
  }
  headers.set("cache-control", hashed ? FILE_CACHE : "no-store");
  return new Response(response.body, { status: response.status, headers });
}
