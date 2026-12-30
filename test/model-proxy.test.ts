import { createModels, InMemoryCredentialStore, normalizeContext } from "@earendil-works/pi-ai";
import type { JsonObject } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { answerModel } from "../offline/model.ts";
import { LENT_MS, LENT_REQUESTS } from "../src/model-proxy.ts";
import { modelProviders } from "../src/models.ts";
import { parseCredential, parseJsonObject } from "../src/parse.ts";
import { Control, fake, nodeState, objects, worker } from "./node-worker.ts";

const LIVE = "https://cloud-agents.example.workers.dev";
const PROXY = `${LIVE}/model-proxy/ada/api.anthropic.com`;
const COPY = "cloud-agents-test-demo";
const RAW = "sk-ant-oat-owners-own";
const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  PROFILE_KEY: "ab".repeat(32),
  PORTAL_DOMAIN: "",
  SERVICE_REPO: "example/cloud-agents",
  WORKER_ORIGIN: LIVE,
});

let state: DurableObjectState;
let control: Control;
/** What the test copies were sent, and what Anthropic was. */
let put: Array<JsonObject>;
let asked: Array<Request>;
let copyAnswers: number;
let anthropic: (request: Request) => Promise<Response>;

const ask = (
  token: string,
  path = "/v1/messages",
  method = "POST",
  headers: { [name: string]: string } = {},
) =>
  worker.fetch(
    new Request(`${PROXY}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...headers },
      ...(method === "POST" && { body: "{}" }),
    }),
    env,
    fake<ExecutionContext>({}),
  );

const signIn = (more: JsonObject = {}) =>
  control.putCredential("ada", "anthropic", {
    type: "oauth",
    access: RAW,
    refresh: "again",
    expires: Date.now() + 86_400_000,
    ...more,
  });

const agentIn = (repo?: string) =>
  control.spawnAgent({
    owner: "ada",
    requester: "ada",
    name: "tester",
    task: "test",
    model: "test",
    ...(repo !== undefined && { repo }),
  }).record.id;

/** Lends to `worker` and gives the token it was put. */
async function lend(name = COPY): Promise<string> {
  const lent = await control.lendTestLogin("ada", { worker: name, token: "copy-token" });
  expect(lent.ok).toBe(true);
  return String(put.at(-1)?.["access"]);
}

/** All of what was sent but the session, which each has of its own. */
const seen = async (requests: Array<Request>) =>
  Promise.all(
    requests.map(async (request) => ({
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: (await request.text()).replaceAll(/"session_id[^,}]*/g, ""),
    })),
  );

const requestsLeft = () =>
  state.storage.sql.exec("SELECT requests_left FROM lent_logins").toArray();

beforeEach(() => {
  put = [];
  asked = [];
  copyAnswers = 200;
  anthropic = async () => Response.json({ ok: true });
  state = nodeState("control");
  control = new Control(state, env);
  objects.Control.getByName.mockImplementation(() => control);
  objects.Directory.getByName.mockImplementation(() => fake({ user: async () => undefined }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname.startsWith("cloud-agents-test-")) {
      put.push({ url: request.url, ...parseJsonObject(await request.text()) });
      return new Response(null, { status: copyAnswers });
    }
    if (url.origin === LIVE) {
      return worker.fetch(request, env, fake<ExecutionContext>({}));
    }
    asked.push(request.clone());
    return anthropic(request);
  });
  signIn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a sign-in lent to a test copy", () => {
  it("is a token of its own, never the owner's", async () => {
    const lent = await control.lendTestLogin("ada", { worker: COPY, token: "copy-token" });
    expect(lent).toEqual({ ok: true, expires: put[0]?.["expires"] });
    expect(put).toEqual([
      {
        url: `https://${COPY}.example.workers.dev/credentials/anthropic`,
        type: "oauth",
        access: expect.stringMatching(/^cloud-agents-lent-sk-ant-oat_[0-9a-f]{48}$/),
        refresh: "kept-by-the-live-service",
        expires: expect.any(Number),
        baseUrl: PROXY,
      },
    ]);
    expect(JSON.stringify(put)).not.toContain(RAW);
    const kept = state.storage.sql.exec("SELECT * FROM lent_logins").toArray();
    expect(JSON.stringify(kept)).not.toContain(String(put[0]?.["access"]));
  });

  it("has pi-ai ask as with a subscription, and streams the answer back", async () => {
    anthropic = answerModel;
    await lend();
    const { url: _, ...sent } = put[0] ?? {};
    const credential = parseCredential(sent);
    const provider = modelProviders().find(({ id }) => id === "anthropic");
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => credential);
    const models = createModels({ credentials });
    if (provider === undefined || credential === undefined) {
      throw new Error("No Anthropic");
    }
    models.setProvider(provider);
    const model = models.getModel("anthropic", "claude-haiku-5-5");
    if (model === undefined) {
      throw new Error("No Haiku");
    }
    const context = normalizeContext({
      messages: [{ role: "user", content: "Through the proxy", timestamp: 0 }],
    });
    const throughProxy = await models.completeSimple(model, context, { sessionId: "a" });
    expect(throughProxy.content).toMatchObject([{ text: "You said: Through the proxy" }]);
    const proxied = asked.splice(0);

    await credentials.modify("anthropic", async () => ({
      type: "oauth",
      access: RAW,
      refresh: "again",
      expires: Date.now() + 86_400_000,
    }));
    await models.completeSimple(model, context, { sessionId: "b" });
    const [first] = proxied;
    expect(first?.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(first?.headers.get("authorization")).toBe(`Bearer ${RAW}`);
    expect(first?.headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
    expect(await seen(proxied)).toEqual(await seen(asked));
  });

  it("passes on what Anthropic says of limits and errors, but no cookies", async () => {
    anthropic = async () =>
      Response.json(
        { type: "error" },
        {
          status: 429,
          headers: {
            "retry-after": "7",
            "anthropic-ratelimit-unified-5h-utilization": "1",
            "set-cookie": "a=b",
          },
        },
      );
    const answer = await ask(await lend(), "/v1/messages?beta=true", "POST", {
      "x-api-key": "other",
      cookie: "c=d",
      "cf-ray": "1",
      "anthropic-beta": "one,two",
    });
    expect(answer.status).toBe(429);
    expect(answer.headers.get("retry-after")).toBe("7");
    expect(answer.headers.get("anthropic-ratelimit-unified-5h-utilization")).toBe("1");
    expect(answer.headers.get("set-cookie")).toBeNull();
    const [sent] = asked;
    expect(sent?.url).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(sent?.headers.get("anthropic-beta")).toBe("one,two");
    for (const name of ["x-api-key", "cookie", "cf-ray"]) {
      expect(sent?.headers.get(name)).toBeNull();
    }
  });

  it("reaches only messages and models, and other paths cost it no request", async () => {
    const token = await lend();
    for (const [method, path] of [
      ["POST", "/v1/messages/batches"],
      ["POST", "/v1/files"],
      ["GET", "/v1/messages"],
      ["DELETE", "/v1/models/claude"],
      ["GET", "/v1/models/../organizations/me"],
      ["GET", "/v1/models/a%2F..%2F..%2Forganizations"],
      ["GET", "/api/oauth/usage"],
      ["POST", "/v1/oauth/token"],
      ["POST", "//evil.example/v1/messages"],
    ] as const) {
      expect((await ask(token, path, method)).status, `${method} ${path}`).toBe(403);
    }
    expect(asked).toEqual([]);
    expect(requestsLeft()).toEqual([{ requests_left: LENT_REQUESTS }]);
    for (const [method, path] of [
      ["POST", "/v1/messages"],
      ["POST", "/v1/messages/count_tokens"],
      ["GET", "/v1/models?limit=5"],
      ["GET", "/v1/models/claude-haiku-5-5"],
    ] as const) {
      expect((await ask(token, path, method)).status, `${method} ${path}`).toBe(200);
      expect(asked.at(-1)?.url).toBe(`https://api.anthropic.com${path}`);
    }
    expect(requestsLeft()).toEqual([{ requests_left: LENT_REQUESTS - 4 }]);
  });

  it("refuses any other token, and other owners", async () => {
    await lend();
    for (const token of [RAW, "copy-token", "cloud-agents-lent-sk-ant-oat_0000"]) {
      expect((await ask(token)).status).toBe(401);
    }
    const other = PROXY.replace("/ada/", "/bob/");
    const answer = await worker.fetch(
      new Request(`${other}/v1/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${String(put[0]?.["access"])}` },
      }),
      env,
      fake<ExecutionContext>({}),
    );
    expect(answer.status).toBe(401);
    expect(asked).toEqual([]);
  });

  it("ends after its time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const token = await lend();
    vi.setSystemTime(Date.now() + LENT_MS - 1);
    expect((await ask(token)).status).toBe(200);
    vi.setSystemTime(Date.now() + 1);
    const answer = await ask(token);
    expect(answer.status).toBe(401);
    expect(await answer.json()).toMatchObject({ error: { type: "authentication_error" } });
    expect(asked).toHaveLength(1);
  });

  it("ends after its requests, also those made at once", async () => {
    const token = await lend();
    state.storage.sql.exec("UPDATE lent_logins SET requests_left = 2");
    const answers = await Promise.all(Array.from({ length: 5 }, () => ask(token)));
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(2);
    expect(answers.filter(({ status }) => status === 403)).toHaveLength(3);
    expect(asked).toHaveLength(2);
    const refused = answers.find(({ status }) => status === 403);
    expect(await refused?.text()).toContain("Call test_copy_login again");
    expect((await ask(await lend())).status).toBe(200);
  });

  it("is replaced by the copy's next one, and stays when that never reached the copy", async () => {
    const first = await lend();
    copyAnswers = 401;
    expect(await control.lendTestLogin("ada", { worker: COPY, token: "wrong" })).toEqual({
      ok: false,
      error: `${COPY} answered 401`,
    });
    expect((await ask(String(put.at(-1)?.["access"]))).status).toBe(401);
    expect((await ask(first)).status).toBe(200);
    copyAnswers = 200;
    const second = await lend();
    expect((await ask(first)).status).toBe(401);
    expect((await ask(second)).status).toBe(200);
  });

  it("ends with its copy, and no other's does", async () => {
    const token = await lend();
    const other = await lend("cloud-agents-test-other");
    control.revokeLentLogin(COPY);
    expect((await ask(token)).status).toBe(401);
    expect((await ask(other)).status).toBe(200);
  });

  it("uses the owner's sign-in of the moment, and none once they signed out", async () => {
    const token = await lend();
    signIn({ access: "sk-ant-oat-renewed" });
    await ask(token);
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer sk-ant-oat-renewed");
    control.deleteCredential("ada", "anthropic");
    expect((await ask(token)).status).toBe(401);
    expect(await control.lendTestLogin("ada", { worker: COPY, token: "t" })).toEqual({
      ok: false,
      error: "There is no Anthropic sign-in to lend",
    });
    expect(asked).toHaveLength(1);
  });

  it("goes on through the service that lent a test copy its own", async () => {
    signIn({ access: "lent-to-this-copy", baseUrl: "https://live.example/model-proxy/ada/x" });
    await ask(await lend(), "/v1/messages?beta=true");
    expect(asked[0]?.url).toBe("https://live.example/model-proxy/ada/x/v1/messages?beta=true");
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer lent-to-this-copy");
  });

  it("goes only to agents of this Worker's repository, for copies that no other agent deployed", async () => {
    const lendAs = (agentId: string) =>
      control.lendTestLogin("ada", { worker: COPY, token: "copy-token" }, agentId);
    const refused = {
      ok: false,
      error: "Only agents started in example/cloud-agents sign in test copies",
    };
    expect(await lendAs(agentIn())).toEqual(refused);
    expect(await lendAs(agentIn("example/other"))).toEqual(refused);
    expect(await lendAs("no-such-agent")).toEqual(refused);
    const mine = agentIn("example/cloud-agents");
    await control.recordTestCopy(mine, COPY);
    expect(await lendAs(agentIn("example/cloud-agents"))).toEqual({
      ok: false,
      error: `Test copy ${COPY} belongs to another agent`,
    });
    expect(put).toEqual([]);
    expect((await lendAs(mine)).ok).toBe(true);
    // An agent that still runs the release before this one asks for the owner's own sign-in, and gets the same.
    expect(
      (await control.lendModelLogin("ada", { worker: COPY, token: "copy-token" }, mine)).ok,
    ).toBe(true);
    expect(JSON.stringify(put)).not.toContain(RAW);
  });
});
