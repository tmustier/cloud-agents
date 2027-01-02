import { expect, it, vi } from "vite-plus/test";
import { GmailSenders, SENDER_ASK_TTL_MS } from "../src/gmail-senders.ts";
import { Directory, fake, temporaryState, objects, worker } from "./node-worker.ts";
import type { Control } from "./node-worker.ts";
import { fc } from "./property.ts";

const callbackUrl = () => "https://page.example/connectors/callback";
const lifetime = 30 * 60 * 1000;

it("a callback survives restart but is routed once to its starter; listing connectors cannot renew it", async () => {
  const env = fake<Env>({
    OWNER: "ada",
    API_TOKEN: "service",
    DOMAIN: "page.example",
    PORTAL_DOMAIN: "",
  });
  await fc.assert(
    fc.asyncProperty(
      fc.uuid(),
      fc.string(),
      fc.constantFrom(0, lifetime - 1, lifetime, lifetime + 1),
      fc.boolean(),
      async (id, suffix, elapsed, memberFirst) => {
        let now = Date.now();
        const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
        try {
          using storage = temporaryState("directory");
          const directory = new Directory(storage, env);
          objects.Directory.getByName.mockReturnValue(directory);
          const state = `${id}.${suffix}`;
          const query = new URLSearchParams({ state, code: "provider-code" });
          const other = new URLSearchParams({ state: `${state}-alt`, code: "other-code" });
          const authUrl = `https://provider.example/?${new URLSearchParams({ state })}`;
          const deliveries: Array<string> = [];
          objects.Control.getByName.mockImplementation((name) =>
            fake<Control>({
              connectConnector: async () => ({ state: "authenticating", authUrl }),
              connectorStatus: async () => [{ id: "sample", authUrl }],
              fetch: async (request: Request) => {
                expect(request.headers.has("authorization")).toBe(false);
                expect(request.headers.has("cookie")).toBe(false);
                deliveries.push(`${name}:${new URL(request.url).searchParams.get("code")}`);
                return new Response(null, { status: 204 });
              },
            }),
          );
          const call = async (url: string, method = "GET") =>
            worker.fetch(
              new Request(url, {
                method,
                headers: { authorization: "Bearer service", cookie: "private=yes" },
              }),
              env,
              fake<ExecutionContext>({}),
            );
          const list = async () =>
            expect((await call("https://page.example/connectors")).status).toBe(200);
          expect((await call("https://page.example/connectors/sample", "POST")).status).toBe(200);
          directory.registerOAuthState(`${state}-alt`, "bea");
          directory.registerOAuthState(`${state}-alt`, "ada");
          now += elapsed;
          objects.Directory.getByName.mockReturnValue(new Directory(storage, env));
          await list();
          const back = async (params: URLSearchParams) => call(`${callbackUrl()}?${params}`);
          for (const params of memberFirst ? [other, query] : [query, other]) {
            const replies = await Promise.all([back(params), back(params)]);
            expect(replies.map((r) => r.status).sort((a, b) => a - b)).toEqual(
              elapsed <= lifetime ? [204, 400] : [400, 400],
            );
          }
          await list();
          expect((await back(query)).status).toBe(400);
          expect(deliveries.sort()).toEqual(
            elapsed <= lifetime ? ["control:provider-code", "owner:bea:other-code"] : [],
          );
        } finally {
          clock.mockRestore();
        }
        objects.Control.getByName.mockClear();
        objects.Directory.getByName.mockClear();
      },
    ),
  );
});

it("sender sign-ins supersede only the same connector and notify just the requesting agent once", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("gmail", "gmail-alt", "gmail-work"), { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom("gmail", "gmail-alt", undefined),
      async (connectors, reverse, wrongAccount, cancelled) => {
        const notices: Array<string> = [];
        const writes: Array<string> = [];
        using state = temporaryState("control");
        const senders = new GmailSenders({
          kv: state.storage.kv,
          read: () => undefined,
          write: (id, value) => {
            expect(value).toContain(`secret-${id}`);
            writes.push(id);
          },
          forget: () => {},
          apps: { read: () => undefined, forget: () => {} },
          accountOf: async () => (wrongAccount ? "other@example.org" : "me@example.org"),
          tell: (by, news) => {
            expect(JSON.stringify(news)).not.toMatch(/secret-|private-/);
            notices.push(`${by.agentId}:${news.connector}`);
          },
          callbackUrl,
          settings: undefined,
          locked: async (_, work) => work(),
        });
        const pending = [];
        for (const [index, connector] of connectors.entries()) {
          const result = await senders.connect(connector, {
            app: { id: connector, secret: `secret-${connector}` },
            by: { agentId: `agent-${index}`, where: "card" },
          });
          if (!("authUrl" in result)) {
            throw new Error("no sign-in");
          }
          expect(result.authUrl).not.toContain("secret-");
          const state = new URL(result.authUrl).searchParams.get("state") ?? "";
          pending.push({ index, connector, state });
        }
        if (cancelled !== undefined) {
          await senders.disconnect(cancelled);
        }
        const exchanges: Array<string> = [];
        vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
          if (init.method !== "POST" || _url.endsWith("/revoke")) {
            return new Response();
          }
          const params = new URLSearchParams(String(init.body));
          exchanges.push(`${params.get("code")}:${params.get("client_secret")}`);
          const email = btoa(JSON.stringify({ email: "Me@example.org" }));
          return Response.json({
            access_token: "private-access",
            refresh_token: "private-renew",
            id_token: `test.${email}.test`,
            scope: "https://www.googleapis.com/auth/gmail.compose",
          });
        });
        try {
          if (reverse) {
            pending.reverse();
          }
          const current = pending.filter(
            ({ index, connector }) =>
              connector !== cancelled && connectors.lastIndexOf(connector) === index,
          );
          for (const { state, index, connector } of pending) {
            const request = new Request(`${callbackUrl()}?state=${state}&code=${index}`);
            const back = async () => senders.onRequest(fake({ request }));
            const [answer, repeated] = await Promise.all([back(), back()]);
            expect(repeated).toBeUndefined();
            if (connector !== cancelled && connectors.lastIndexOf(connector) === index) {
              expect(answer?.status).toBe(wrongAccount ? 400 : 200);
              expect(await answer?.text()).not.toMatch(/secret-|private-/);
            } else {
              expect(answer).toBeUndefined();
            }
          }
          expect(notices).toEqual(
            current.map(({ index, connector }) => `agent-${index}:${connector}`),
          );
          expect(exchanges).toEqual(
            current.map(({ index, connector }) => `${index}:secret-${connector}`),
          );
          expect(writes).toEqual(wrongAccount ? [] : current.map(({ connector }) => connector));
        } finally {
          vi.unstubAllGlobals();
        }
      },
    ),
  );
});

it("persists GmailSenders invalid_grant revocation and enforces senderAsk TTL", async () => {
  let now = 1_800_000_000_000;
  let stored: string | undefined = JSON.stringify({
    app: { id: "app-id", secret: "app-secret" },
    address: "me@example.org",
    renewal: "refresh-1",
    token: "expired-token",
    until: now - 1000,
  });
  using state = temporaryState("control");
  const senders = new GmailSenders({
    kv: state.storage.kv,
    read: () => stored,
    write: (_id, value) => {
      stored = value;
    },
    forget: () => {
      stored = undefined;
    },
    apps: { read: () => undefined, forget: () => {} },
    accountOf: async () => "me@example.org",
    tell: () => {},
    callbackUrl,
    settings: undefined,
    locked: async (_, work) => work(),
    now: () => now,
  });

  let tokenRequests = 0;
  vi.stubGlobal("fetch", async () => {
    tokenRequests += 1;
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  });
  try {
    expect(senders.stateOf("gmail")).toBe("active");
    const first = await senders.token("gmail");
    expect(first).toEqual({ problem: expect.stringContaining("sign-in for sending has expired") });
    expect(tokenRequests).toBe(1);
    expect(senders.hasEnded("gmail")).toBe(true);
    expect(senders.stateOf("gmail")).toBe("revoked");

    // Subsequent calls short-circuit on the persisted revocation without hitting Google again.
    const second = await senders.token("gmail");
    expect(second).toEqual({ problem: expect.stringContaining("sign-in for sending has expired") });
    expect(tokenRequests).toBe(1);

    // Expired senderAsk callbacks are rejected after SENDER_ASK_TTL_MS.
    const started = await senders.connect("gmail", {
      app: { id: "app-id", secret: "app-secret" },
    });
    if (!("authUrl" in started)) {
      throw new Error("expected authUrl");
    }
    const oauthState = new URL(started.authUrl).searchParams.get("state") ?? "";
    now += SENDER_ASK_TTL_MS + 1;
    const expired = await senders.onRequest(
      fake({ request: new Request(`${callbackUrl()}?state=${oauthState}&code=late`) }),
    );
    expect(expired?.status).toBe(400);
    expect(await expired?.text()).toContain("expired");
    expect(tokenRequests).toBe(1);

    // Disconnect clears persisted revocation.
    await senders.disconnect("gmail");
    expect(senders.hasEnded("gmail")).toBe(false);
    expect(senders.stateOf("gmail")).toBe("none");
  } finally {
    vi.unstubAllGlobals();
  }
});
