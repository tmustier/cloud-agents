import { pageAt } from "./page-route";
import type { PortalPlace } from "./portals";

const FILE =
  /^\/(?:assets\/(?:[\w.-]+\/)?[\w.-]+|connector-icons\/[\w-]+\.png|icon\.(?:png|svg)|manifest\.webmanifest|notifications\.js|THIRD-PARTY-NOTICES\.txt)$/;
const PORTAL = /^\/portal\/([\w-]{1,100})\/(\d{1,5})$/;
const API = "/api";

const AGENT = String.raw`agents\/[\w-]{1,100}`;
const NAMED = String.raw`[\w.-]{1,100}`;
const UPLOAD = String.raw`[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}`;

const CALLS: ReadonlyMap<string, RegExp> = new Map([
  [
    "GET",
    new RegExp(
      String.raw`^\/(?:list|models|limits|usage-report|bills|search(?:\/said)?|repositories|projects(?:\/${NAMED}\/agents)?|profiles|links|runners|sandbox-provider|details|how-you-decide|secrets|approvals|push|drafts\/[\w-]{1,100}|whoami|workspace|credentials|connectors(?:\/directory|\/${NAMED}\/accounts)?|logins(?:\/${NAMED})?|files\/[\w-]{1,100}|tiles\/(?:light|dark)\/\d{1,2}\/\d{1,7}\/\d{1,7}|voice\/voices|agents|${AGENT}(?:\/(?:stream|snapshot|since-asked|changes|files|usage|profile|link|entries(?:\/\d+(?:\/(?:images\/\d+|approvals))?)?))?)$`,
    ),
  ],
  [
    "POST",
    new RegExp(
      String.raw`^\/(?:logout|voice\/(?:transcribe|call|sample)|app-events|files(?:\/parts|\/${UPLOAD}\/whole)?|drafts\/[\w-]{1,100}|push(?:\/remove)?|users|approvals\/[\da-f]{64}|logins(?:\/${NAMED})?|connectors\/${NAMED}(?:\/(?:accounts|sender|sign-in))?|projects|profiles|providers|said(?:\/[\w-]{1,100}\/\d{1,3})?|agents|${AGENT}\/(?:messages|settings|name|compact|skip|abort|retry|stop|stop-sandbox|archive|restore|seen|pin|later|desktop|voice|watches|schedules|portals|sharing|link|project|given))$`,
    ),
  ],
  [
    "PUT",
    new RegExp(
      String.raw`^\/(?:workspace|app-events|details|how-you-decide|sandbox-provider|cost-settings|cost-projects|pin-order|(?:credentials|secrets|connectors|projects|plan-prices)\/${NAMED}|files\/${UPLOAD}\/parts\/\d{1,5}|${AGENT}\/profile)$`,
    ),
  ],
  [
    "DELETE",
    new RegExp(
      String.raw`^\/(?:(?:credentials|secrets|connectors|logins|users|projects|profiles|providers)\/${NAMED}|connectors\/${NAMED}\/sender|files\/${UPLOAD}\/parts|${AGENT}\/link)$`,
    ),
  ],
]);
const SOCKETS =
  /^\/(?:list\/events|agents\/[\w-]{1,100}\/(?:desktop\/(?:stream|control)|terminal|voice\/room))$/;

// agent-default (not a user rule): 2026-12-22 — only for built files, whose names change with their content.
const FILE_CACHE = "private, max-age=31536000, immutable";
// agent-default (not a user rule): 2026-12-29 — services' logos, which keep their name when they change.
const LOGO_CACHE = "private, max-age=86400";

const cacheOf = (path: string): string =>
  path.startsWith("/assets/")
    ? FILE_CACHE
    : path.startsWith("/connector-icons/")
      ? LOGO_CACHE
      : "no-store";

export const FIRST_SCRIPT = "sha256-IaSqKITpTev+cL24SjO41aY948S6yLfr94Bpi54TUus=";

const PAGE_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval' '${FIRST_SCRIPT}'`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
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

export type WebRequest =
  | { kind: "page"; chatId?: string }
  | { kind: "file" }
  | { kind: "portal"; place: PortalPlace; path?: string }
  | { kind: "api"; url: URL };

export function webRequest(url: URL, hasPortals = false): WebRequest | undefined {
  const page = pageAt(url.pathname);
  if (page !== undefined) {
    return { kind: "page", chatId: page.id };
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
  if (!hasPortals && /\/portals(?:\/|$)/.test(url.pathname)) {
    return undefined;
  }
  if (url.pathname.startsWith(`${API}/`)) {
    const inner = new URL(url);
    inner.pathname = url.pathname.slice(API.length);
    return { kind: "api", url: inner };
  }
  return undefined;
}

const SIDE_EFFECTING_GET = new RegExp(String.raw`^\/(?:voice\/voices|${AGENT}\/files)$`);

function isSameOriginGet(request: Request, inner: URL): boolean {
  return (
    request.headers.get("sec-fetch-site") === "same-origin" ||
    request.headers.get("origin") === inner.origin
  );
}

// The browser sends the page's login with every request, so a change, a socket, or a GET that wakes a container or
// changes state must also come from the page's own origin.
export function webRefusal(request: Request, inner: URL): string | undefined {
  if (request.headers.get("upgrade") !== null) {
    if (request.method !== "GET" || !SOCKETS.test(inner.pathname)) {
      return "not available here";
    }
  } else if (CALLS.get(request.method)?.test(inner.pathname) !== true) {
    return "not available here";
  } else if (request.method === "GET") {
    const wakesOrMutates =
      SIDE_EFFECTING_GET.test(inner.pathname) ||
      (inner.pathname.startsWith("/drafts/") && inner.searchParams.has("revision"));
    if (!wakesOrMutates) {
      return undefined;
    }
    return isSameOriginGet(request, inner) ? undefined : "sent from another site";
  }
  return request.headers.get("origin") === inner.origin ? undefined : "sent from another site";
}

// Cloudflare's assets serve the page itself for a missing file, as happens while a deploy rolls out. Cached under a
// script's address, that would break the page until the cache expires.
export function assetAnswer(
  response: Response,
  kind: "page" | "file",
  path = "/",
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
  const framed = portalDomain === "" ? "'self'" : `'self' https://*.${portalDomain}`;
  headers.set(
    "content-security-policy",
    `${PAGE_HEADERS["content-security-policy"]}; frame-src ${framed}`,
  );
  headers.set("cache-control", cacheOf(path));
  return new Response(response.body, { status: response.status, headers });
}

export function withBoot(page: Response, boot: Promise<string | undefined>): Response {
  return new HTMLRewriter()
    .on("body", {
      element: (body) => {
        body.onEndTag(async (end) => {
          const json = await boot;
          if (json !== undefined) {
            end.before(`<script type="application/json" id="boot">${inScript(json)}</script>`, {
              html: true,
            });
          }
        });
      },
    })
    .transform(page);
}

export const inScript = (json: string): string => json.replaceAll("<", String.raw`\u003c`);
