const PAGE = /^\/(?:$|new$|usage$|a\/[\w-]{1,100}(?:\/(?:changes|desktop))?$)/;
const FILE = /^\/(?:assets\/[\w.-]+|icon\.(?:png|svg)|manifest\.webmanifest|notifications\.js)$/;
const API = "/api";

const READS =
  /^\/(?:models|limits|usage-report|search|repositories|secrets|approvals|push|files\/[\w-]{1,100}|agents(?:\/[\w-]{1,100}(?:\/(?:stream|changes|files|usage|entries(?:\/\d+(?:\/images\/\d+)?)?))?)?)$/;
const WRITES =
  /^\/(?:files|push(?:\/remove)?|approvals\/[\da-f]{64}|agents(?:\/[\w-]{1,100}\/(?:messages|settings|name|compact|abort|stop|archive|restore|seen|pin|desktop|watches|schedules))?)$/;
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
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export type WebRequest = { kind: "page" } | { kind: "file" } | { kind: "api"; url: URL };

/** What of the browser's page `url` asks for; undefined for the token API. */
export function webRequest(url: URL): WebRequest | undefined {
  if (PAGE.test(url.pathname)) {
    return { kind: "page" };
  }
  if (FILE.test(url.pathname)) {
    return { kind: "file" };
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
 */
export function assetAnswer(response: Response, kind: "page" | "file", hashed = false): Response {
  const isPage = response.headers.get("content-type")?.startsWith("text/html") === true;
  if (kind === "file" && (!response.ok || isPage)) {
    return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) {
    headers.set(name, value);
  }
  headers.set("cache-control", hashed ? FILE_CACHE : "no-store");
  return new Response(response.body, { status: response.status, headers });
}
