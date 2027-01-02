import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { scheduler } from "node:timers/promises";
import { promisify } from "node:util";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { portalDomainProblem } from "../scripts/portal-domain.ts";
import { Portals, START_SERVER, STOP_SERVER } from "../src/portal-server.ts";
import {
  answerPortal,
  entrance,
  insidePort,
  isPortalHost,
  parsePortal,
  portalPlace,
  portalSettings,
} from "../src/portals.ts";
import type { PortalPlace, PortalRow } from "../src/portals.ts";
import { assetAnswer, webRefusal, webRequest } from "../src/web.ts";

const withoutDomain = (path: string) => webRequest(new URL(`https://agents.example${path}`), false);
const AGENT = "0f9b6a52-7c1e-4d5e-9f3b-2a4c6e8d0b1f";
const HOST = `${AGENT}-3000.portals.example`;
const PLACE = { agent: AGENT, port: 3000 };
const settings = await portalSettings({
  PORTAL_DOMAIN: "portals.example",
  DOMAIN: "agents.example",
  API_TOKEN: "secret",
});
if (settings === undefined) {
  throw new Error("portals are off");
}

describe("a portal's address", () => {
  it("names one port of one agent", () => {
    expect(portalPlace(HOST, "portals.example")).toEqual(PLACE);
    for (const host of [
      "portals.example",
      `${AGENT}.portals.example`,
      `${AGENT}-0.portals.example`,
      `${AGENT}-03000.portals.example`,
      `${AGENT}-65536.portals.example`,
      `x.${HOST}`,
      `${AGENT}-3000.portals.example.evil.example`,
      `${AGENT}-3000-portals.example`,
    ]) {
      expect(portalPlace(host, "portals.example")).toBeUndefined();
    }
  });

  it("keeps everything else off the domain, and is off without one", () => {
    for (const host of ["portals.example", HOST, `x.${HOST}`, `${HOST}.`, HOST.toUpperCase()]) {
      expect(isPortalHost(host, "portals.example")).toBe(true);
    }
    for (const host of ["agents.example", "myportals.example", "portals.example.evil.example"]) {
      expect(isPortalHost(host, "portals.example")).toBe(false);
      expect(isPortalHost(host, "")).toBe(false);
    }
  });

  it("needs every setting", async () => {
    const all = { PORTAL_DOMAIN: "p.example", DOMAIN: "a.example", API_TOKEN: "s" };
    expect(await portalSettings(all)).toBeDefined();
    for (const missing of ["PORTAL_DOMAIN", "DOMAIN", "API_TOKEN"]) {
      expect(await portalSettings({ ...all, [missing]: "" })).toBeUndefined();
    }
  });
});

type Asked = { place: PortalPlace; request: Request };

async function ask(
  url: string,
  headers: Record<string, string> = {},
  init: RequestInit = {},
  answer = new Response("the app"),
) {
  const asked: Array<Asked> = [];
  const response = await answerPortal(
    new Request(url, { ...init, headers }),
    settings,
    async (place, request) => {
      asked.push({ place, request });
      return answer;
    },
  );
  return { response, asked: asked[0] };
}

const OPENS = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

async function session(place: PortalPlace = PLACE): Promise<string> {
  if (settings === undefined) {
    throw new Error("portals are off");
  }
  const { response } = await ask(await entrance(place, "/", settings));
  return response.headers.get("set-cookie")?.split(";")[0] ?? "";
}

describe("signing in to a portal", () => {
  it("sends a stranger to the page's sign-in, and comes back with a ticket for a session", async () => {
    const { response, asked } = await ask(`https://${HOST}/a?b=1`, OPENS);
    expect(asked).toBeUndefined();
    const signIn = new URL(response.headers.get("location") ?? "");
    expect(signIn.origin).toBe("https://agents.example");
    expect(webRequest(signIn, true)).toEqual({ kind: "portal", place: PLACE, path: "/a?b=1" });

    const entered = await ask(await entrance(PLACE, "/a?b=1", settings));
    expect(entered.asked).toBeUndefined();
    expect(entered.response.headers.get("location")).toBe(`https://${HOST}/a?b=1`);
    const cookie = entered.response.headers.get("set-cookie") ?? "";
    for (const part of [
      `__Secure-portal-${AGENT}-3000=`,
      "; Secure",
      "; HttpOnly",
      "; Partitioned",
    ]) {
      expect(cookie).toContain(part);
    }
    const visit = await ask(`https://${HOST}/a?b=1`, {
      ...OPENS,
      cookie: cookie.split(";")[0] ?? "",
    });
    expect(await visit.response.text()).toBe("the app");
    expect(visit.asked?.place).toEqual(PLACE);
  });

  it("never lets a ticket lead anywhere else", async () => {
    for (const path of ["//evil.example/x", "https://evil.example", String.raw`/\evil.example`]) {
      const { response } = await ask(await entrance(PLACE, path, settings));
      expect(new URL(response.headers.get("location") ?? "").host).toBe(HOST);
    }
    for (const to of [
      "https://evil.example/",
      "/x",
      `http://${HOST}/`,
      `https://${HOST}.evil.example/`,
      `https://${AGENT}-3001.portals.example/`,
    ]) {
      const enter = new URL(await entrance(PLACE, "/", settings));
      enter.searchParams.set("to", to);
      const { response } = await ask(enter.href);
      expect([403, 404]).toContain(response.status);
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("gives tickets and sessions only where no app answers", async () => {
    const url = new URL(await entrance(PLACE, "/", settings));
    expect(url.host).toBe("signin.portals.example");
    const { response, asked } = await ask(url.href);
    expect([response.status, asked]).toEqual([303, undefined]);
    expect(response.headers.get("location")).toBe(`https://${HOST}/`);
    // On the app's own name, where its service worker sees addresses, a ticket is good for nothing.
    url.host = HOST;
    const there = await ask(url.href);
    expect([there.response.status, there.response.headers.get("set-cookie")]).toEqual([401, null]);
  });

  it("takes neither another port's session, nor a ticket as one, nor one signed elsewhere", async () => {
    const ticket = new URL(await entrance(PLACE, "/", settings)).searchParams.get("ticket");
    const elsewhere = await portalSettings({
      PORTAL_DOMAIN: "portals.example",
      DOMAIN: "agents.example",
      API_TOKEN: "another",
    });
    const forged = await entrance(PLACE, "/", elsewhere ?? settings);
    expect((await ask(forged)).response.status).toBe(403);
    for (const cookie of [
      "",
      `__Secure-portal-${AGENT}-3000=a.b.c`,
      `__Secure-portal-${AGENT}-3000=${ticket}`,
      (await session()).replace("-3000=", "-3001="),
      (await session({ agent: AGENT, port: 3001 })).replace("-3001=", "-3000="),
      await session({ agent: AGENT, port: 3001 }),
      await session({ agent: "another", port: 3000 }),
    ]) {
      const { response, asked } = await ask(`https://${HOST}/`, { cookie });
      expect([response.status, asked]).toEqual([401, undefined]);
    }
  });

  it("finds the session beside a cookie another portal's script added", async () => {
    const cookie = `__Secure-portal-${AGENT}-3000=x; ${await session()}`;
    expect((await ask(`https://${HOST}/`, { cookie })).asked).toBeDefined();
  });

  it("does not show the sign-in inside another page", async () => {
    const { response } = await ask(`https://${HOST}/`, { ...OPENS, "sec-fetch-dest": "iframe" });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("Open in a new tab");
  });

  it("is off without its settings, and on other names", async () => {
    const off = await answerPortal(new Request(`https://${HOST}/`), undefined, async () => {
      throw new Error("asked");
    });
    expect(off.status).toBe(404);
    expect((await ask("https://portals.example/")).response.status).toBe(404);
  });

  it("checks web session validity when a portal ticket or cookie carries a sessionId", async () => {
    let active = true;
    const isSessionActive = async () => active;
    const ticketUrl = await entrance(PLACE, "/", settings, "ada", "sess-123");
    const traded = await answerPortal(
      new Request(ticketUrl),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    expect(traded.status).toBe(303);
    const cookie = (traded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const allowed = await answerPortal(
      new Request(`https://${HOST}/`, { headers: { cookie } }),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    expect(allowed.status).toBe(200);

    active = false;
    const revokedCookie = await answerPortal(
      new Request(`https://${HOST}/`, { headers: { cookie } }),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    expect(revokedCookie.status).toBe(401);

    const revokedTicket = await answerPortal(
      new Request(ticketUrl),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    expect(revokedTicket.status).toBe(403);

    // Cookie without sessionId (Bearer/Access) still works even when session check returns false.
    const bearerTicket = await entrance(PLACE, "/", settings, "ada");
    const bearerTraded = await answerPortal(
      new Request(bearerTicket),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    const bearerCookie = (bearerTraded.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const bearerAllowed = await answerPortal(
      new Request(`https://${HOST}/`, { headers: { cookie: bearerCookie } }),
      settings,
      async () => new Response("the app"),
      async () => true,
      isSessionActive,
    );
    expect(bearerAllowed.status).toBe(200);
  });
});

describe("what passes between the owner and the app", () => {
  it("keeps the session, the person and the public name from the app", async () => {
    const { asked } = await ask(
      `https://${HOST}//deep/x?q=1`,
      {
        cookie: `theme=dark; ${await session()}; ${await session({ agent: AGENT, port: 3001 })}; CF_Authorization=page`,
        "proxy-authorization": "Basic eDp5",
        "cf-connecting-ip": "1.2.3.4",
        "cf-access-jwt-assertion": "a.b.c",
        "x-forwarded-for": "1.2.3.4",
        origin: `https://${HOST}`,
        referer: `https://${HOST}/form`,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "content-type": "text/plain",
      },
      { method: "POST", body: "hello" },
    );
    const request = asked?.request;
    const url = new URL(request?.url ?? "");
    expect([insidePort(url), url.pathname, url.search]).toEqual([3000, "//deep/x", "?q=1"]);
    expect(await request?.text()).toBe("hello");
    expect(Object.fromEntries(request?.headers ?? [])).toEqual({
      cookie: "theme=dark",
      origin: "http://localhost:3000",
      referer: "http://localhost:3000/form",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-origin",
      "content-type": "text/plain",
    });
  });

  it("never passes on this service's own tokens, over sockets either, but leaves an app its logins", async () => {
    const cookie = await session();
    const kinds: Array<Record<string, string>> = [
      {},
      { upgrade: "websocket", origin: `https://${HOST}` },
    ];
    for (const upgrade of kinds) {
      for (const ours of ["secret", `ca_${"0a".repeat(24)}`, `rnr_${"0a".repeat(24)}`]) {
        for (const authorization of [`Bearer ${ours}`, `bearer  ${ours} `]) {
          const { asked } = await ask(`https://${HOST}/`, { cookie, authorization, ...upgrade });
          expect(asked?.request.headers.get("authorization")).toBeNull();
        }
      }
      for (const authorization of ["Bearer the-apps-own", "Basic eDp5"]) {
        const { asked } = await ask(`https://${HOST}/`, { cookie, authorization, ...upgrade });
        expect(asked?.request.headers.get("authorization")).toBe(authorization);
      }
    }
  });

  it("refuses what another site sends with the session", async () => {
    const cookie = await session();
    const foreign: Array<[Record<string, string>, string]> = [
      [{ origin: "https://evil.example" }, "POST"],
      [{ origin: `https://${AGENT}-3001.portals.example`, upgrade: "websocket" }, "GET"],
      [{ "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" }, "GET"],
      [{ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }, "POST"],
    ];
    for (const [headers, method] of foreign) {
      const { response, asked } = await ask(`https://${HOST}/`, { ...headers, cookie }, { method });
      expect([response.status, asked]).toEqual([403, undefined]);
    }
    const link = await ask(`https://${HOST}/`, {
      ...OPENS,
      "sec-fetch-site": "cross-site",
      cookie,
    });
    expect(link.asked).toBeDefined();
  });

  it("lets only the page frame the app, and keeps its redirects and cookies on its own name", async () => {
    const headers = new Headers({
      location: "http://localhost:3000/login#x",
      "x-frame-options": "DENY",
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'; img-src *",
    });
    headers.append("set-cookie", "a=1; Path=/; Domain=portals.example; SameSite=Lax");
    headers.append("set-cookie", `__Secure-portal-${AGENT}-3001=stolen; Path=/; Secure`);
    const app = new Response(null, { status: 302, headers });
    const { response } = await ask(`https://${HOST}/`, { cookie: await session() }, {}, app);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`https://${HOST}/login#x`);
    expect(response.headers.get("x-frame-options")).toBeNull();
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'self'; img-src *, frame-ancestors 'self' https://agents.example",
    );
    expect(response.headers.getSetCookie()).toEqual([
      "a=1; Path=/; Secure; SameSite=None; Partitioned",
    ]);
  });

  it("leaves redirects elsewhere alone", async () => {
    for (const location of ["/next", "https://github.com/login", "http://localhost:4000/"]) {
      const app = new Response(null, { status: 302, headers: { location } });
      const { response } = await ask(`https://${HOST}/`, { cookie: await session() }, {}, app);
      expect(response.headers.get("location")).toBe(location);
    }
  });
});

const policy = (domain?: string) =>
  assetAnswer(new Response(""), "page", "/", domain).headers.get("content-security-policy");

describe("portals on the page", () => {
  it("opens and closes them from the page alone, and shows only them inside it", () => {
    const url = new URL("https://agents.example/api/agents/a1/portals");
    const inner = new URL("https://agents.example/agents/a1/portals");
    const post = (origin: string) => new Request(url, { method: "POST", headers: { origin } });
    expect(webRefusal(post("https://agents.example"), inner)).toBeUndefined();
    expect(webRefusal(post(`https://${HOST}`), inner)).toBe("sent from another site");
    expect(webRequest(new URL("https://agents.example/a/a1/portal/3000"), true)).toEqual({
      kind: "page",
      chatId: "a1",
    });
    expect(policy("portals.example")).toContain("frame-src 'self' https://*.portals.example");
    expect(policy()).toMatch(/frame-src 'self'$/);
  });

  it("keeps a way back on a portal link even without a domain, with the API off", () => {
    expect(withoutDomain("/a/a1/portal/3000")).toEqual({ kind: "page", chatId: "a1" });
    expect(withoutDomain("/portal/a1/3000")).toMatchObject({ kind: "portal" });
    expect(withoutDomain("/api/agents/a1/portals")).toBeUndefined();
    expect(withoutDomain("/a/a1")).toEqual({ kind: "page", chatId: "a1" });
  });

  it("must be on a registered domain of their own", () => {
    for (const [portals, page] of [
      ["portals.example.com", "agents.example.com"],
      ["example.com", "agents.example.com"],
      ["agents.example.com", "example.com"],
      ["Portals.Example.co.uk", "agents.example.co.uk"],
      ["co.uk", "agents.example.com"],
      ["my-portals.dev", undefined],
    ] as const) {
      expect(portalDomainProblem(portals, page)).toBeDefined();
    }
    expect(portalDomainProblem("my-portals.dev", "agents.example.com")).toBeUndefined();
    expect(portalDomainProblem("one.co.uk", "two.co.uk")).toBeUndefined();
  });

  it("checks what an agent asks for", () => {
    expect(parsePortal({ port: 3000, command: " npm run dev " })).toEqual({
      port: 3000,
      command: "npm run dev",
      title: "Port 3000",
      path: "/",
    });
    const wrong: Array<JsonObject> = [
      { command: "x" },
      { port: 0, command: "x" },
      { port: 70_000, command: "x" },
      { port: 3000 },
      { port: 3000, command: "x", path: "admin" },
    ];
    for (const args of wrong) {
      expect(typeof parsePortal(args)).toBe("string");
    }
  });
});

function setUp(isOn = true) {
  const state = {
    kept: new Map<string, unknown>(),
    listed: new Array<PortalRow>(),
    ran: new Array<string>(),
    answers: undefined as Response | undefined,
    isDown: false,
    isArchived: false,
    later: 0,
    used: 0,
    interactions: 0,
    start: () => Promise.resolve("started\n"),
  };
  const portals = new Portals({
    kv: {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for the object's storage.
      get: <T>(key: string) => structuredClone(state.kept.get(key)) as T | undefined,
      put: (key, value) => void state.kept.set(key, value),
    },
    machine: {
      visit: async () => state.answers,
      run: async (script, { PORT }) => {
        state.ran.push(`${script === START_SERVER ? "start" : "?"} ${PORT}`);
        return state.start();
      },
      runIfAwake: async (script, { PORT }) => {
        state.ran.push(`${script === STOP_SERVER ? "stop" : "?"} ${PORT}`);
      },
    },
    address: (port) => `https://${port}.example`,
    isOn,
    publishLater: async () => void state.later++,
    used: async () => void state.used++,
    interaction: () => state.interactions++,
    changed: async (rows) => {
      if (state.isDown) {
        throw new Error("Control restarts");
      }
      state.listed = state.isArchived ? [] : rows;
      return rows.length === 0 || !state.isArchived;
    },
  });
  return { portals, state };
}

const APP = { port: 3000, command: "npm run dev", title: "App", path: "/" };
const visit = (headers: Record<string, string> = OPENS, port = 3000) =>
  new Request(`http://portal.internal:${port}/x`, { headers });
const settled = () =>
  new Promise((resolve) => {
    setTimeout(resolve);
  });

describe("an agent's portals", () => {
  it("saves all visits but keeps the machine for a page, a new asset and actual input", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    state.answers = new Response(null);
    await portals.serve(visit());
    await portals.serve(visit({ "sec-fetch-dest": "script" }));
    expect(state.interactions).toBe(2);
    const passive: Array<Record<string, string>> = [
      { "sec-fetch-dest": "script" },
      { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" },
      { "sec-fetch-mode": "no-cors", accept: "text/x-vite-ping" },
      { upgrade: "websocket", "sec-websocket-protocol": "vite-hmr" },
    ];
    for (const headers of passive) {
      await portals.serve(visit(headers));
    }
    await portals.serve(new Request(visit({}), { method: "POST" }));
    expect([state.interactions, state.used]).toEqual([2, 7]);
    const input = new Request(visit({ "x-cloud-agents-portal-input": "1" }), { method: "POST" });
    expect((await portals.serve(input)).status).toBe(204);
    expect([state.interactions, state.used]).toEqual([3, 7]);
  });

  it("keeps one that works, without telling its command, until it is closed", async () => {
    const { portals, state } = setUp();
    expect(await portals.open(APP)).toBeUndefined();
    expect(state.listed).toEqual([{ port: 3000, title: "App", path: "/" }]);
    expect((await portals.serve(visit(OPENS, 3001))).status).toBe(404);
    expect(await portals.close(3001)).toEqual([]);
    expect(await portals.close()).toEqual([APP]);
    expect(state.listed).toEqual([]);
    expect(state.ran).toEqual(["stop 3000", "start 3000", "stop 3000"]);
    expect((await portals.serve(visit())).status).toBe(404);
  });

  it("ignores what was kept while there is no domain", async () => {
    const { portals, state } = setUp(false);
    state.kept.set("portals", [APP]);
    state.answers = new Response("the app");
    expect(portals.list()).toEqual([]);
    expect((await portals.serve(visit())).status).toBe(404);
    state.listed = [APP];
    // The agent was stopped or archived, so its portals must not be back with the domain.
    expect(await portals.close()).toEqual([APP]);
    expect([state.kept.get("portals"), state.listed, state.ran]).toEqual([[], [], []]);
  });

  it("closes for good though nobody can be told, and tells later", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    state.answers = new Response(new ReadableStream({}));
    const reader = (await portals.serve(visit())).body?.getReader();
    state.isDown = true;
    state.ran = [];
    expect(await portals.close(3000)).toEqual([APP]);
    await expect(reader?.read()).rejects.toThrow();
    expect(state.ran).toEqual(["stop 3000"]);
    expect((await portals.serve(visit())).status).toBe(404);
    expect([state.later, state.listed.length]).toEqual([1, 1]);
    await portals.publish();
    expect(state.later).toBe(2);
    state.isDown = false;
    await portals.publish();
    expect([state.later, state.listed]).toEqual([2, []]);
  });

  it("stays closed when it was still being opened", async () => {
    const { portals, state } = setUp();
    const { promise: isStarting, resolve: starting } = Promise.withResolvers<void>();
    const { promise: started, resolve: finish } = Promise.withResolvers<string>();
    state.start = () => {
      starting();
      return started;
    };
    const opening = portals.open(APP);
    await isStarting;
    expect(await portals.close()).toEqual([]);
    finish("started\n");
    expect((await opening)?.text).toContain("closed");
    expect([portals.list(), state.listed]).toEqual([[], []]);
    expect(state.ran).toEqual(["stop 3000", "start 3000", "stop 3000", "stop 3000"]);

    state.start = async () => "started\n";
    expect(await portals.open(APP)).toBeUndefined();
    expect(portals.list()).toEqual([APP]);
  });

  it("keeps the last of two openings, one after the other", async () => {
    const { portals, state } = setUp();
    const { promise: started, resolve: finish } = Promise.withResolvers<string>();
    state.start = () => started;
    const first = portals.open(APP);
    await settled();
    state.start = async () => "started\n";
    const second = portals.open({ ...APP, title: "Second" });
    await settled();
    expect(state.ran.filter((one) => one.startsWith("start"))).toHaveLength(1);
    finish("started\n");
    expect((await first)?.text).toContain("opened again");
    expect(await second).toBeUndefined();
    expect(portals.list()).toMatchObject([{ title: "Second" }]);
    expect(state.ran.at(-1)).toBe("start 3000");
  });

  it("ends a server a visitor started when the portal closed meanwhile", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    const { promise: started, resolve: finish } = Promise.withResolvers<string>();
    state.start = () => started;
    await portals.serve(visit());
    await portals.close(3000);
    state.ran = [];
    finish("started\n");
    await settled();
    expect(state.ran).toEqual(["stop 3000"]);
  });

  it("closes what an archived agent has when it can be listed again", async () => {
    const { portals, state } = setUp();
    state.isDown = true;
    await portals.open(APP);
    expect([portals.list().length, state.later]).toEqual([1, 1]);
    Object.assign(state, { isDown: false, isArchived: true });
    await portals.publish();
    expect([portals.list(), state.listed]).toEqual([[], []]);
    expect(state.ran.at(-1)).toBe("stop 3000");
  });

  it("ends what is still open when it closes", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    state.answers = new Response(readable);
    const reader = (await portals.serve(visit())).body?.getReader();
    void writer.write(new TextEncoder().encode("one"));
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("one");
    await portals.close(3000);
    await expect(reader?.read()).rejects.toThrow();
    await expect(writer.closed).rejects.toThrow();
  });

  it("does not keep one whose server doesn't start, and says why", async () => {
    const { portals, state } = setUp();
    state.start = async () => "local\nListening on localhost";
    expect(await portals.open(APP)).toMatchObject({
      text: expect.stringContaining("0.0.0.0"),
      log: "Listening on localhost",
    });
    expect(portals.list()).toEqual([]);
    expect(state.ran.at(-1)).toBe("stop 3000");
  });

  it("starts the server again when a person opens it, once, and for nobody else", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    state.ran = [];
    expect((await portals.serve(visit({ "sec-fetch-mode": "cors" }))).status).toBe(503);
    expect((await portals.serve(visit({ upgrade: "websocket" }))).status).toBe(503);
    expect(state.ran).toEqual([]);

    const { promise: ended, resolve: finish } = Promise.withResolvers<string>();
    const { promise: started, resolve: finishAgain } = Promise.withResolvers<string>();
    state.start = () => ended;
    for (let tries = 0; tries < 2; tries++) {
      const waiting = await portals.serve(visit());
      expect([waiting.status, (await waiting.text()).includes("refresh")]).toEqual([503, true]);
    }
    expect(state.ran).toEqual(["start 3000"]);
    finish("ended\n<b>no such file</b>");
    await settled();
    const failed = await (await portals.serve(visit())).text();
    expect(failed).toContain("&#60;b&#62;no such file");
    expect(failed).not.toContain("refresh");
    state.start = () => started;
    await portals.serve(visit());
    expect(state.ran).toEqual(["start 3000", "start 3000"]);
    finishAgain("started\n");
    await settled();
    state.answers = new Response("the app");
    expect(await (await portals.serve(visit())).text()).toBe("the app");
  });

  it("serializes open() after an in-flight serve() lazy-restart and drops stale lazy errors", async () => {
    const { portals, state } = setUp();
    await portals.open(APP);
    state.ran = [];

    const lazy = Promise.withResolvers<string>();
    state.start = () => lazy.promise;
    const waiting = await portals.serve(visit());
    expect(waiting.status).toBe(503);
    expect(portals.phase(3000)).toBe("lazyStarting");
    expect(state.ran).toEqual(["start 3000"]);

    state.start = async () => "started\n";
    const reopening = portals.open({ ...APP, title: "Replacement" });
    await settled();
    expect(portals.phase(3000)).toBe("opening");
    // open() stopped the lazy start and is waiting for it to settle before starting Replacement.
    expect(state.ran.filter((one) => one === "start 3000")).toHaveLength(1);

    // While open() is in flight, another visitor navigation does not kick off a duplicate start.
    expect((await portals.serve(visit())).status).toBe(503);
    expect(state.ran.filter((one) => one === "start 3000")).toHaveLength(1);

    // The interrupted lazy start fails, but must not poison Replacement with a stale error.
    lazy.resolve("ended\nstale lazy error");
    expect(await reopening).toBeUndefined();
    expect(portals.phase(3000)).toBe("idle");
    expect(portals.list()).toMatchObject([{ title: "Replacement" }]);
    expect(state.ran.at(-1)).toBe("start 3000");

    // Next navigation sees a fresh starting state, not the stale lazy error.
    state.start = () => new Promise<string>(() => {});
    const afterReopen = await portals.serve(visit());
    expect(afterReopen.status).toBe(503);
    expect(await afterReopen.text()).not.toContain("stale lazy error");
  });
});

const PORT = "38417";
const bash = async (script: string, env: Record<string, string> = {}) => {
  const script_ = script.replaceAll("/run/portals", "/tmp/portals-test");
  const { stdout } = await promisify(execFile)("bash", ["-c", script_], {
    env: { ...process.env, PORT, LIMIT: "30", ...env },
  });
  return stdout.trim().split("\n");
};
const serve = (host: string) =>
  `echo up; exec node -e 'require("http").createServer((_, r) => r.end("hi")).listen(+process.env.PORT, "${host}")'`;

describe.runIf(process.platform === "linux")("starting a server", { timeout: 40_000 }, () => {
  afterEach(async () => void (await bash(STOP_SERVER)));

  it("waits for it, starts it once, and ends it", async () => {
    expect(await bash(START_SERVER, { COMMAND: serve("0.0.0.0") })).toEqual(["started", "up"]);
    expect(await (await fetch(`http://127.0.0.1:${PORT}`)).text()).toBe("hi");
    expect(await bash(START_SERVER, { COMMAND: "exit 1" })).toEqual(["listening", "up"]);
    await bash(STOP_SERVER);
    await expect(fetch(`http://127.0.0.1:${PORT}`)).rejects.toThrow();
  });

  it.each(["127.0.0.1", "::1"])("detects a server listening only on %s", async (host) => {
    expect((await bash(START_SERVER, { COMMAND: serve(host) }))[0]).toBe("local");
    await bash(STOP_SERVER);
  });

  it("reports the error from one that ends before listening", async () => {
    expect(await bash(START_SERVER, { COMMAND: "echo oops >&2; exit 3" })).toEqual([
      "ended",
      "oops",
    ]);
  });

  it("recognizes a server that takes too long", async () => {
    expect(await bash(START_SERVER, { COMMAND: "sleep 60", LIMIT: "1" })).toEqual(["slow"]);
    await bash(STOP_SERVER);
  });

  it("gives up at once when it is ended while it starts", async () => {
    const starting = bash(START_SERVER, { COMMAND: "sleep 60", LIMIT: "30" });
    await scheduler.wait(500);
    await bash(STOP_SERVER);
    // Bash may add that its job was "Terminated".
    expect((await starting)[0]).toBe("ended");
  });

  it("uses what listens already", async () => {
    const server = createServer().listen(Number(PORT), "0.0.0.0");
    await once(server, "listening");
    expect(await bash(START_SERVER, { COMMAND: "exit 1" })).toEqual(["listening"]);
    server.close();
  });
});
