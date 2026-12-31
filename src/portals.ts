import { jwtVerify, SignJWT } from "jose";
import type { JsonObject } from "@earendil-works/pi-durable";

/** A port of an agent's sandbox its owner may open. */
export type PortalRow = {
  port: number;
  title: string;
  /** Where it opens, from `/` on. */
  path: string;
};

export type Portal = PortalRow & {
  /** Starts the server, now and whenever it is opened while nothing listens. */
  command: string;
};

export type PortalSettings = {
  /** Every name under it is a portal. */
  domain: string;
  /** Where the page is, whose sign-in portals use. */
  page: string;
  /** Signs tickets and sessions. */
  key: Uint8Array;
  /** The service's own, which no app may be sent. */
  token: string;
};

export type PortalPlace = { agent: string; port: number };

/**
 * The one name under the domain where no app ever answers. It takes tickets, as an app's service worker would see the
 * address of every page opened on the app's own name.
 */
const SIGN_IN = "signin";
/** Sent to every portal, as only the domain is common to them and `SIGN_IN`; each takes its own and no app gets any. */
const COOKIE = "__Secure-portal-";
// agent-default (not a user rule): 2026-12-26 — how long the browser may take to follow the redirect.
const TICKET_SECONDS = 60;
// agent-default (not a user rule): 2026-12-26 — after it the browser goes through the page's sign-in again.
const SESSION_SECONDS = 24 * 60 * 60;

/** Undefined unless every setting is there, so that a half-configured Worker opens nothing. */
export async function portalSettings(env: {
  PORTAL_DOMAIN: string;
  DOMAIN: string;
  API_TOKEN: string | undefined;
}): Promise<PortalSettings | undefined> {
  if (env.PORTAL_DOMAIN === "" || env.DOMAIN === "" || !env.API_TOKEN) {
    return undefined;
  }
  const secret = new TextEncoder().encode(`portals:${env.API_TOKEN}`);
  return {
    domain: env.PORTAL_DOMAIN.toLowerCase(),
    page: `https://${env.DOMAIN}`,
    token: env.API_TOKEN,
    key: new Uint8Array(await crypto.subtle.digest("SHA-256", secret)),
  };
}

/** Whether `host` belongs to portals, so that nothing else may answer there. */
export function isPortalHost(host: string, domain: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  const parent = domain.toLowerCase();
  return parent !== "" && (name === parent || name.endsWith(`.${parent}`));
}

const LABEL = /^([\w-]+)-(\d{1,5})$/;

export function isPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

export function portalPlace(host: string, domain: string): PortalPlace | undefined {
  const [, agent, digits] = LABEL.exec(host.toLowerCase().slice(0, -domain.length - 1)) ?? [];
  const port = Number(digits);
  const place = agent === undefined ? undefined : { agent, port };
  return place !== undefined && isPort(port) && host.toLowerCase() === hostOf(place, domain)
    ? place
    : undefined;
}

function hostOf({ agent, port }: PortalPlace, domain: string): string {
  return `${agent}-${port}.${domain.toLowerCase()}`;
}

export function portalOrigin(place: PortalPlace, domain: string): string {
  return `https://${hostOf(place, domain)}`;
}

/** `path` as a place on `origin`; its start page when it leads elsewhere. */
function within(origin: string, path: string): URL {
  const url = URL.canParse(path, origin) ? new URL(path, origin) : undefined;
  return url?.origin === origin ? url : new URL(origin);
}

type Pass = "ticket" | "session";

function sign(
  host: string,
  pass: Pass,
  seconds: number,
  key: Uint8Array,
  owner?: string,
  sessionId?: string,
): Promise<string> {
  const claims: Record<string, string> = {};
  if (owner !== undefined) {
    claims["owner"] = owner;
  }
  if (sessionId !== undefined) {
    claims["sessionId"] = sessionId;
  }
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(host)
    .setSubject(pass)
    .setExpirationTime(`${seconds}s`)
    .sign(key);
}

const cookieOf = ({ agent, port }: PortalPlace) => `${COOKIE}${agent}-${port}`;

/** Trades a ticket for the session of the portal it names. */
async function enter(
  url: URL,
  { domain, key }: PortalSettings,
  isOwnerActive?: (owner: string) => Promise<boolean>,
  isSessionActive?: (sessionId: string) => Promise<boolean>,
): Promise<Response> {
  const ticket = url.searchParams.get("ticket") ?? undefined;
  const asked = url.searchParams.get("to") ?? "";
  const to = URL.canParse(asked) ? new URL(asked) : undefined;
  const place = to === undefined ? undefined : portalPlace(to.hostname, domain);
  if (to === undefined || place === undefined || to.origin !== portalOrigin(place, domain)) {
    return notePage(404, "There is no portal here.");
  }
  const verified = await verifyPortalToken(ticket, to.hostname, "ticket", key);
  if (verified === undefined) {
    return notePage(403, "This link has expired.", { label: "Open the portal", href: to.href });
  }
  if (
    isOwnerActive !== undefined &&
    (verified.owner === undefined || !(await isOwnerActive(verified.owner)))
  ) {
    return notePage(403, "This account no longer has access to this portal.");
  }
  if (
    verified.sessionId !== undefined &&
    isSessionActive !== undefined &&
    !(await isSessionActive(verified.sessionId))
  ) {
    return notePage(403, "This session is no longer active.");
  }
  const session = await sign(
    to.hostname,
    "session",
    SESSION_SECONDS,
    key,
    verified.owner,
    verified.sessionId,
  );
  return leadTo(
    to.href,
    `${cookieOf(place)}=${session}; Domain=${domain}; Path=/; Secure; HttpOnly; SameSite=None; Partitioned; Max-Age=${SESSION_SECONDS}`,
  );
}

async function verifyPortalToken(
  token: string | undefined,
  host: string,
  pass: Pass,
  key: Uint8Array,
): Promise<{ owner: string | undefined; sessionId: string | undefined } | undefined> {
  if (token === undefined) {
    return undefined;
  }
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ["HS256"],
      audience: host,
      subject: pass,
      requiredClaims: ["exp"],
    });
    const rawOwner = payload["owner"];
    const owner = typeof rawOwner === "string" && rawOwner !== "" ? rawOwner : undefined;
    const rawSessionId = payload["sessionId"];
    const sessionId =
      typeof rawSessionId === "string" && rawSessionId !== "" ? rawSessionId : undefined;
    return { owner, sessionId };
  } catch {
    return undefined;
  }
}

/** An address that opens the portal at `path` within a minute, for the owner's browser alone. */
export async function entrance(
  place: PortalPlace,
  path: string,
  { domain, key }: PortalSettings,
  owner?: string,
  sessionId?: string,
): Promise<string> {
  const origin = portalOrigin(place, domain);
  const to = within(origin, path);
  const url = new URL(`https://${SIGN_IN}.${domain}/`);
  url.searchParams.set(
    "ticket",
    await sign(to.hostname, "ticket", TICKET_SECONDS, key, owner, sessionId),
  );
  url.searchParams.set("to", to.href);
  return url.href;
}

/** Where a browser opens one of `agent`'s portals now, and the address that asks for a sign-in. */
export async function portalEntrance(
  agent: { id: string; portals?: Array<PortalRow> } | undefined,
  port: number,
  path: string | undefined,
  env: Parameters<typeof portalSettings>[0],
  owner?: string,
  sessionId?: string,
): Promise<{ url: string; address: string } | undefined> {
  const settings = await portalSettings(env);
  const portal = agent?.portals?.find((one) => one.port === port);
  if (agent === undefined || settings === undefined || portal === undefined) {
    return undefined;
  }
  const place: PortalPlace = { agent: agent.id, port };
  return {
    url: await entrance(place, path ?? portal.path, settings, owner, sessionId),
    address: `${portalOrigin(place, settings.domain)}${portal.path}`,
  };
}

/** `GET` on the page's host: signs the owner in to a portal and opens it. */
export function portalSignIn(place: PortalPlace, path: string, page: string): string {
  const url = new URL(`/portal/${place.agent}/${place.port}`, page);
  url.searchParams.set("to", path);
  return url.href;
}

/** Whether a person opens or reloads a page, instead of a page asking for something. */
export function isNavigation(request: Request): boolean {
  const mode = request.headers.get("sec-fetch-mode");
  return (
    request.method === "GET" &&
    request.headers.get("upgrade") === null &&
    (mode === null
      ? request.headers.get("accept")?.includes("text/html") === true
      : mode === "navigate")
  );
}

/** The browser sends the session with every request, so those another site makes are refused. */
function isForeign(request: Request, origin: string): boolean {
  const from = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  return (
    !isNavigation(request) &&
    ((from !== null && from !== origin) || site === "same-site" || site === "cross-site")
  );
}

function cookiesOf(request: Request): Array<string> {
  return (request.headers.get("cookie") ?? "").split(/;\s*/).filter((cookie) => cookie !== "");
}

/**
 * Answers a request to a portal's host: signs the browser in, or passes the owner's request to `ask`, which gets it
 * without the session and without anything about the person.
 */
export async function answerPortal(
  request: Request,
  settings: PortalSettings | undefined,
  ask: (place: PortalPlace, request: Request) => Promise<Response>,
  isOwnerActive?: (owner: string) => Promise<boolean>,
  isSessionActive?: (sessionId: string) => Promise<boolean>,
): Promise<Response> {
  const url = new URL(request.url);
  if (settings !== undefined && url.origin === `https://${SIGN_IN}.${settings.domain}`) {
    return enter(url, settings, isOwnerActive, isSessionActive);
  }
  const place = settings === undefined ? undefined : portalPlace(url.hostname, settings.domain);
  if (settings === undefined || place === undefined) {
    return notePage(404, "There is no portal here.");
  }
  const origin = portalOrigin(place, settings.domain);
  if (url.protocol !== "https:") {
    return leadTo(`${origin}${url.pathname}${url.search}`);
  }
  const start = `${cookieOf(place)}=`;
  const sessions = cookiesOf(request).filter((cookie) => cookie.startsWith(start));
  // Another portal's scripts can add a cookie of this name, though not read or replace the real one.
  const verified = (
    await Promise.all(
      sessions.map((cookie) =>
        verifyPortalToken(cookie.slice(start.length), url.hostname, "session", settings.key),
      ),
    )
  ).filter(
    (item): item is { owner: string | undefined; sessionId: string | undefined } =>
      item !== undefined,
  );
  let authorized = false;
  for (const item of verified) {
    const ownerOk =
      isOwnerActive === undefined ||
      (item.owner !== undefined && (await isOwnerActive(item.owner)));
    if (!ownerOk) {
      continue;
    }
    const sessionOk =
      item.sessionId === undefined ||
      isSessionActive === undefined ||
      (await isSessionActive(item.sessionId));
    if (sessionOk) {
      authorized = true;
      break;
    }
  }
  if (!authorized) {
    if (!isNavigation(request)) {
      return new Response("Sign in to this portal first.", { status: 401 });
    }
    // The page's sign-in can't be shown inside another page.
    return request.headers.get("sec-fetch-dest") === "iframe"
      ? notePage(401, "Sign in to this portal again.", {
          label: "Open in a new tab",
          href: url.href,
        })
      : leadTo(portalSignIn(place, `${url.pathname}${url.search}`, settings.page));
  }
  if (isForeign(request, origin)) {
    return new Response("Sent from another site.", { status: 403 });
  }
  return toVisitor(
    await ask(place, toApp(request, place.port, settings.token)),
    place.port,
    origin,
    settings.page,
  );
}

/** What the sandbox's object reads the port from; the app never sees this name. */
const INSIDE = "http://portal.internal";

export function insidePort(url: URL): number | undefined {
  return url.hostname === new URL(INSIDE).hostname ? Number(url.port || 80) : undefined;
}

/** Development servers answer to this name alone, so an app sees requests as if made on its own machine. */
export const localOrigin = (port: number) => new URL(`http://localhost:${port}`).origin;

const ABOUT_THE_PERSON =
  /^(?:cf-|x-forwarded-|x-real-ip$|true-client-ip$|cdn-loop$|forwarded$|proxy-authorization$)/;

/** Whether an `authorization` is for this service, unlike the logins apps have themselves. */
function isOurs(authorization: string, token: string): boolean {
  const [, given] = /^\s*bearer\s+(.*?)\s*$/i.exec(authorization) ?? [];
  return given !== undefined && (given === token || /^(?:ca|rnr|gh)_[0-9a-f]{48}$/.test(given));
}

function toApp(request: Request, port: number, token: string): Request {
  const { origin, pathname, search } = new URL(request.url);
  const headers = new Headers(request.headers);
  const personal = [...headers.keys()].filter((name) => ABOUT_THE_PERSON.test(name));
  for (const name of personal) {
    headers.delete(name);
  }
  if (isOurs(headers.get("authorization") ?? "", token)) {
    headers.delete("authorization");
  }
  const cookies = cookiesOf(request).filter((one) => !/^(?:__Secure-portal-|CF_\w+=)/.test(one));
  headers.delete("cookie");
  if (cookies.length > 0) {
    headers.set("cookie", cookies.join("; "));
  }
  if (headers.get("origin") === origin) {
    headers.set("origin", localOrigin(port));
  }
  const referer = headers.get("referer");
  if (referer?.startsWith(`${origin}/`) === true) {
    headers.set("referer", `${localOrigin(port)}${referer.slice(origin.length)}`);
  } else {
    headers.delete("referer");
  }
  const inside = new URL(INSIDE);
  inside.port = String(port);
  inside.pathname = pathname;
  inside.search = search;
  return new Request(new Request(inside, request), { headers, redirect: "manual" });
}

/** Lets the page, and nobody else, show the app beside the chat, with the cookies the app sets. */
function toVisitor(response: Response, port: number, origin: string, page: string): Response {
  if (response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  const location = headers.get("location");
  if (location !== null && URL.canParse(location)) {
    const to = new URL(location);
    if (
      /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(to.hostname) &&
      (to.port || "80") === String(port)
    ) {
      headers.set("location", `${origin}${to.pathname}${to.search}${to.hash}`);
    }
  }
  headers.delete("x-frame-options");
  const policy = headers.get("content-security-policy");
  if (policy !== null) {
    headers.set(
      "content-security-policy",
      policy.replaceAll(/(?:^|(?<=[;,]))\s*frame-ancestors[^;,]*;?/gi, ""),
    );
  }
  headers.append("content-security-policy", `frame-ancestors 'self' ${page}`);
  const cookies = headers.getSetCookie();
  headers.delete("set-cookie");
  for (const cookie of cookies.filter((one) => !one.startsWith(COOKIE))) {
    const kept = cookie
      .split(";")
      .filter((part) => !/^\s*(?:domain|samesite|secure|partitioned)\s*(?:=|$)/i.test(part))
      .join(";");
    headers.append("set-cookie", `${kept}; Secure; SameSite=None; Partitioned`);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function leadTo(location: string, session?: string): Response {
  const headers = new Headers({
    location,
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  });
  if (session !== undefined) {
    headers.set("set-cookie", session);
  }
  return new Response(null, { status: 303, headers });
}

const escaped = (text: string) =>
  text.replaceAll(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** What a portal shows when the app itself can't. */
export function notePage(
  status: number,
  text: string,
  more: { label?: string; href?: string; log?: string; again?: boolean } = {},
): Response {
  const parts = [
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Portal</title>`,
    more.again === true ? `<meta http-equiv="refresh" content="2">` : "",
    `<style>body{display:grid;place-content:center;justify-items:center;gap:16px;min-height:100dvh;margin:0;padding:24px;box-sizing:border-box;font:16px/1.45 system-ui,sans-serif;color-scheme:light dark}p{margin:0;text-align:center}pre{max-width:calc(100vw - 48px);box-sizing:border-box;margin:0;overflow:auto;font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}</style>`,
    `<p>${escaped(text)}</p>`,
    more.href === undefined
      ? ""
      : `<p><a href="${escaped(more.href)}" target="_blank" rel="noreferrer">${escaped(more.label ?? "Open")}</a></p>`,
    more.log === undefined || more.log === "" ? "" : `<pre>${escaped(more.log)}</pre>`,
  ];
  return new Response(parts.join(""), {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

/** What the agent asked for, or why that can't be. */
export function parsePortal(args: JsonObject): Portal | string {
  const text = (name: string) => (typeof args[name] === "string" ? args[name].trim() : "");
  const port = typeof args["port"] === "number" ? args["port"] : Number.NaN;
  if (!isPort(port)) {
    return "port must be a number from 1 to 65535.";
  }
  if (text("command") === "") {
    return "command is required: what starts the server.";
  }
  const path = text("path");
  if (path !== "" && !path.startsWith("/")) {
    return "path must start with /.";
  }
  return {
    port,
    command: text("command"),
    title: text("title") || `Port ${port}`,
    path: path || "/",
  };
}
