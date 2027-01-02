import browser from "../src/browser-parts.json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { wranglerDiagnostic } from "../src/wrangler";
import { Egress } from "../src/egress.ts";
import type { EgressProps } from "../src/egress.ts";
import { parseSecretUse, secretExports, secretHeaders, secretHosts } from "../src/secrets.ts";

const deployment = {
  CLOUD_AGENTS_DOMAIN: "agents.test",
  ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
};

const secrets = [
  {
    name: "PAY",
    value: "pay-value",
    updatedAt: 1,
    use: parseSecretUse({ kind: "proxy", hosts: ["api.pay.example/v1"] }),
  },
  { name: "PLAIN", value: "plain-value", updatedAt: 1, use: parseSecretUse({ kind: "env" }) },
];

const loadKb = vi.hoisted(() => vi.fn(async (_id: string) => true));
const agentFetch = vi.hoisted(() =>
  vi.fn<(id: string, input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(),
);
const control = vi.hoisted(() => ({
  forwarding: vi.fn(async () => ({ route: "on", runners: ["home"] })),
  recordPushes: vi.fn<(agentId: string, pushes: Array<object>) => Promise<void>>(async () => {}),
  recordTestCopy: vi.fn<(agentId: string, worker: string) => Promise<void>>(async () => {}),
  revokeLentLogin: vi.fn<(worker: string) => Promise<void>>(async () => {}),
  testCopyOwner: vi.fn<
    (worker: string) => Promise<{ agentId: string; deployedAt: number | null } | undefined>
  >(async () => undefined),
  agentRepo: vi.fn<(agentId: string) => Promise<string | undefined>>(async () => undefined),
  recordEgress: vi.fn<(entry: { credential?: string }) => Promise<void>>(async () => {}),
  agentSecretHosts: vi.fn<(agentId: string) => Promise<Array<string>>>(),
  agentSecretHeaders: vi.fn<(...of: [string, string, string]) => Promise<Array<object>>>(),
  agentSecretExports: vi.fn<(agentId: string) => Promise<string>>(),
  keepAntigravitySignIn: vi.fn<
    (owner: string, agentId: string, files: string, ticket: string) => Promise<boolean>
  >(async (_owner, _agentId, _files, ticket) => ticket === "newest"),
  redeemTypedSecret: vi.fn<(agentId: string, ticket: string) => Promise<object | undefined>>(),
  secret: vi.fn<(owner: string, provider: string) => Promise<string | undefined>>(
    async (_, provider) => `${provider}-value`,
  ),
}));

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
  DurableObject: class {},
  exports: {
    Control: { getByName: () => control },
    Agent: {
      getByName: (id: string) => ({
        loadKnowledgeBase: () => loadKb(id),
        fetch: (input: RequestInfo | URL, init?: RequestInit) => agentFetch(id, input, init),
      }),
    },
  },
}));

vi.mock("cloudflare:sockets", () => ({ connect: () => undefined }));
vi.mock("../src/connectors", () => ({ connectorById: () => undefined }));

/** Stands in for a platform object with only the parts used here. */
function fake<T>(parts: unknown): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the point of a fake.
  return parts as T;
}

let agents = 0;

const stored = new Map<string, string>();
const files = {
  get: async (key: string) => {
    const kept = stored.get(key);
    return kept === undefined ? null : { body: new Response(kept).body, size: kept.length };
  },
  put: async (key: string, body: ReadableStream) => {
    stored.set(key, await new Response(body).text());
  },
};

async function putSignIn(headers: HeadersInit): Promise<number> {
  const url = "https://environment.cloud-agents.internal/antigravity";
  const request = new Request(url, { method: "PUT", headers, body: "files" });
  return (await send(request, {}, { agentId: "machine" })).response.status;
}

/** What reaches the internet when a sandbox sends `request`. */
async function send(
  url: string | Request,
  headers: HeadersInit = {},
  props: Partial<EgressProps> = {},
  answer: (request: Request) => Promise<Response> = async () => new Response("answer"),
) {
  const sent = vi.fn(answer);
  vi.stubGlobal("fetch", sent);
  const context = {
    props: {
      owner: "ada",
      agentId: `agent-${agents++}`,
      target: "sandbox",
      ...props,
    },
    waitUntil: () => {},
  };
  const egress = new Egress(
    fake<ExecutionContext<EgressProps>>(context),
    fake<Env>({
      OWNER: "ada",
      ACCOUNT_ID: "a",
      SERVICE_REPO: "tmustier/cloud-agents",
      FILES: files,
      ...deployment,
    }),
  );
  const response = await egress.fetch(
    typeof url === "string" ? new Request(url, { headers }) : url,
  );
  return { request: sent.mock.calls[0]?.[0], response };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  control.recordEgress.mockClear();
  control.testCopyOwner.mockReset().mockResolvedValue(undefined);
  control.agentRepo.mockReset().mockResolvedValue(undefined);
  control.agentSecretHosts.mockImplementation(async () => secretHosts(secrets));
  control.agentSecretHeaders.mockImplementation(async (_, host, path) =>
    secretHeaders(secrets, { host, path }),
  );
  control.agentSecretExports.mockImplementation(async () => secretExports(secrets));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a sandbox's requests", () => {
  it("serves only pinned browser parts inside a sandbox and checks owner and size on writes", async () => {
    const part = browser.parts.at(-1);
    if (!part) {
      throw new Error("No browser parts");
    }
    const url = `https://environment.cloud-agents.internal/browser/${part.sha256}`;
    expect((await send(url, { "Sec-Fetch-Site": "none" })).response.status).toBe(403);
    expect((await send(url, {}, { target: "github" })).response.status).toBe(403);
    expect((await send(`${url}extra`)).response.status).toBe(404);
    expect((await send(url)).response.status).toBe(404);
    const put = () => new Request(url, { method: "PUT", body: "unverified" });
    expect((await send(put(), {}, { owner: "other" })).response.status).toBe(403);
    expect((await send(put())).response.status).toBe(400);
    const read = vi
      .spyOn(files, "get")
      .mockResolvedValueOnce({ body: new Response("download").body, size: part.size });
    const served = await send(url);
    expect(read).toHaveBeenCalledWith(`runtime/browser/${part.sha256}`);
    expect(await served.response.text()).toBe("download");
    expect(served.request).toBeUndefined();
  });
  it("serves ranges of a project image of the sandbox's owner alone, and to no page", async () => {
    const url = "https://environment.cloud-agents.internal/project-image/one-2";
    expect((await send(url, { "Sec-Fetch-Site": "none" })).response.status).toBe(403);
    expect((await send(url, {}, { target: "github" })).response.status).toBe(403);
    expect((await send(new Request(url, { method: "PUT", body: "x" }))).response.status).toBe(403);
    expect((await send(url)).response.status).toBe(404);
    const read = vi
      .spyOn(files, "get")
      .mockResolvedValueOnce({ body: new Response("part").body, size: 9 });
    const served = await send(url, { range: "bytes=4-7" }, { owner: "grace" });
    expect(read).toHaveBeenCalledWith("project-images/grace/one-2.sqfs", {
      range: expect.any(Headers),
    });
    expect([served.response.status, await served.response.text()]).toEqual([206, "part"]);
    expect(served.request).toBeUndefined();
  });

  it("mounts the KB for the sandbox alone, not a page or another client", async () => {
    const url = "https://environment.cloud-agents.internal/knowledge-base";
    expect((await send(url, { origin: "https://example.org" })).response.status).toBe(403);
    expect((await send(url, {}, { target: "github" })).response.status).toBe(403);
    expect((await send(url, {}, { agentId: "reader" })).response.status).toBe(204);
    expect(loadKb.mock.calls).toEqual([["reader"]]);
    loadKb.mockResolvedValueOnce(false);
    expect((await send(url)).response.status).toBe(503);
  });

  it("stores an Antigravity sign-in only by the ticket it comes with", async () => {
    expect(await putSignIn({ "X-Antigravity-Start": "newest" })).toBe(204);
    expect(control.keepAntigravitySignIn).toHaveBeenLastCalledWith(
      "ada",
      "machine",
      "files",
      "newest",
    );
    expect(await putSignIn({ "X-Antigravity-Start": "older" })).toBe(403);
    expect(await putSignIn({})).toBe(403);
  });

  it("keeps what the Antigravity CLI remembers for the next machine of the same agent alone", async () => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor(_length: number) {
          super();
        }
      },
    );
    const url = "https://environment.cloud-agents.internal/antigravity/memory";
    const memory = async (method: string, props: Partial<EgressProps>, body?: string) => {
      const headers = { ...(body !== undefined && { "content-length": String(body.length) }) };
      const request = new Request(url, { method, headers, ...(body !== undefined && { body }) });
      const { response } = await send(request, {}, props);
      return [response.status, await response.text()];
    };
    const own = { agentId: "one" };
    expect(await memory("GET", own)).toEqual([404, "Nothing kept"]);
    expect(await memory("PUT", own, "heron")).toEqual([204, ""]);
    expect([...stored.keys()]).toEqual(["workspaces/ada/one/antigravity.tar.zst"]);
    expect(await memory("GET", own)).toEqual([200, "heron"]);
    expect(await memory("GET", { agentId: "two" })).toEqual([404, "Nothing kept"]);
    expect(await memory("GET", { ...own, target: "github" })).toEqual([403, "Forbidden"]);
    expect(await memory("DELETE", own)).toEqual([400, "Not a memory"]);
  });

  it("skips forwarding lookups on legacy interception bindings and explicit off bindings", async () => {
    control.forwarding.mockClear();
    for (const props of [{}, { routingOff: true }]) {
      const { request } = await send("https://example.org/", {}, props);
      expect(request?.url).toBe("https://example.org/");
    }
    expect(control.forwarding).not.toHaveBeenCalled();
  });

  it("refuses the deployment's sign-in hosts before forwarding an ordinary request or CONNECT", async () => {
    control.forwarding.mockClear();
    const hosts = Object.values(deployment);
    for (const host of hosts) {
      const { request, response } = await send(`https://${host}/`);
      expect(request).toBeUndefined();
      expect(response.status).toBe(403);
    }
    const reply = vi.fn();
    vi.stubGlobal(
      "WebSocketPair",
      class {
        0 = {};
        1 = { accept: vi.fn(), send: reply, close: vi.fn() };
      },
    );
    // Node's Response rejects status 101; Workers return it with the browser WebSocket.
    vi.stubGlobal("Response", class {});
    for (const host of hosts) {
      await send(
        "http://192.0.2.1/browser-connect",
        { upgrade: "websocket", "x-browser-connect": `${host}:443` },
        { routingOff: false },
      );
      expect(reply).toHaveBeenLastCalledWith(JSON.stringify({ status: 403 }));
    }
    expect(reply).toHaveBeenCalledTimes(hosts.length);
    expect(control.forwarding).not.toHaveBeenCalled();
  });

  it("relays Antigravity tunnels through the Agent Durable Object when enabled", async () => {
    agentFetch.mockReset();
    const reply = vi.fn();
    vi.stubGlobal(
      "WebSocketPair",
      class {
        0 = {};
        1 = { accept: vi.fn(), send: reply, close: vi.fn() };
      },
    );
    vi.stubGlobal("Response", class {});
    const upgraded = { status: 101, webSocket: { accept: vi.fn() } };
    agentFetch.mockResolvedValueOnce(fake<Response>(upgraded));
    const { response } = await send(
      "http://192.0.2.1/browser-connect",
      { upgrade: "websocket", "x-browser-connect": "daily-cloudcode-pa.googleapis.com:443" },
      { agentId: "agy-agent", tunnelViaAgent: true },
    );
    expect(response).toBe(upgraded);
    expect(agentFetch).toHaveBeenCalledWith(
      "agy-agent",
      "https://agent.internal/antigravity-tunnel",
      {
        headers: {
          upgrade: "websocket",
          "x-owner": "ada",
          "x-agent-id": "agy-agent",
          "x-host": "daily-cloudcode-pa.googleapis.com",
          "x-port": "443",
        },
      },
    );

    agentFetch.mockRejectedValueOnce(new Error("reset"));
    await send(
      "http://192.0.2.1/browser-connect",
      { upgrade: "websocket", "x-browser-connect": "aicode.googleapis.com:443" },
      { agentId: "agy-agent", tunnelViaAgent: true },
    );
    expect(reply).toHaveBeenLastCalledWith(JSON.stringify({ status: 503 }));

    await send(
      "http://192.0.2.1/browser-connect",
      { upgrade: "websocket", "x-browser-connect": "example.com:443" },
      { agentId: "agy-agent", tunnelViaAgent: true },
    );
    expect(reply).toHaveBeenLastCalledWith("direct");
    expect(agentFetch).toHaveBeenCalledTimes(2);
  });

  it("get a proxy secret in place of what the tool sent, and the log names it", async () => {
    const { request } = await send("https://api.pay.example/v1/charges", {
      authorization: "Bearer added-by-egress",
    });
    expect(request?.headers.get("authorization")).toBe("Bearer pay-value");
    expect(control.recordEgress.mock.calls[0]?.[0]).toMatchObject({ credential: "PAY" });
    expect(JSON.stringify(control.recordEgress.mock.calls)).not.toContain("pay-value");
  });

  it("never relay proxy secrets through a home runner, even when it is required", async () => {
    const url = "https://api.pay.example/v1/charges";
    const bestEffort = await send(url, {}, { routingOff: false });
    expect(bestEffort.request?.headers.get("authorization")).toBe("Bearer pay-value");
    control.forwarding.mockResolvedValueOnce({ route: "runner:home", runners: ["home"] });
    const required = await send(url, {}, { routingOff: false });
    expect(required.request).toBeUndefined();
    expect(required.response.status).toBe(503);
    expect(await required.response.text()).toBe("Platform credentials cannot be routed");
  });

  it("get it on the usual port, however that is written", async () => {
    const { request } = await send("https://api.pay.example:443/v1/charges");
    expect(request?.headers.get("authorization")).toBe("Bearer pay-value");
  });

  it("don't get it over HTTP, elsewhere, on another port, by a path that leaves its folder, or when a page in Chrome made them", async () => {
    const pay = "https://api.pay.example/v1/charges";
    const bare: Array<[string, Record<string, string>?]> = [
      ["http://api.pay.example/v1/charges"],
      ["https://api.pay.example/v2/charges"],
      ["https://other.example/v1/charges"],
      ["https://api.pay.example:8443/v1/charges"],
      ["https://api.pay.example/v1/..%2fadmin"],
      ["https://api.pay.example/v1/%252e%252e%252fadmin"],
      ["https://api.pay.example/v1/..;/admin"],
      [pay, { "sec-fetch-site": "cross-site" }],
      [pay, { "sec-fetch-site": "none" }],
      [pay, { origin: "https://evil.example" }],
    ];
    for (const [url, headers] of bare) {
      const { request } = await send(url, headers);
      expect(request?.url).toBe(url);
      expect(request?.headers.get("authorization")).toBeNull();
    }
  });

  it("don't widen the agent's allowlist", async () => {
    const { request, response } = await send(
      "https://api.pay.example/v1/",
      {},
      { allowedDomains: ["example.com"] },
    );
    expect(request).toBeUndefined();
    expect(response.status).toBe(403);
  });

  it("get the GitHub login, unless a secret for GitHub takes its place", async () => {
    const usual = await send("https://api.github.com/user");
    expect(usual.request?.headers.get("authorization")).toBe("Bearer github-value");
    const use = parseSecretUse({ kind: "proxy", hosts: ["api.github.com"] });
    const ownSecrets = [{ name: "OWN", value: "own-value", updatedAt: 1, use }];
    control.agentSecretHosts.mockImplementation(async () => secretHosts(ownSecrets));
    control.agentSecretHeaders.mockImplementation(async (_, host, path) =>
      secretHeaders(ownSecrets, { host, path }),
    );
    const { request } = await send("https://api.github.com/user");
    expect(request?.headers.get("authorization")).toBe("Bearer own-value");
  });

  it("have the commits they put on GitHub noted for their agent, and arrive there unchanged", async () => {
    const sha = "b".repeat(40);
    const line = `${"a".repeat(40)} ${sha} refs/heads/main\0 report-status`;
    const push = `${(line.length + 4).toString(16).padStart(4, "0")}${line}0000PACK`;
    const url = "https://github.com/Ada/App.git/git-receive-pack";
    const { request } = await send(
      new Request(url, { method: "POST", body: push }),
      {},
      { agentId: "pusher" },
    );
    expect(await request?.text()).toBe(push);
    await vi.waitFor(() =>
      expect(control.recordPushes).toHaveBeenCalledWith("pusher", [{ repo: "ada/app", sha }]),
    );
  });

  it("get the owner's read-only analytics key for Cloudflare's GraphQL only, unless they send their own", async () => {
    const graphql = "https://api.cloudflare.com/client/v4/graphql";
    const usual = await send(new Request(graphql, { method: "POST", body: "{}" }));
    expect(usual.request?.headers.get("authorization")).toBe("Bearer cloudflare-analytics-value");
    expect(control.recordEgress.mock.calls.at(-1)?.[0]).toMatchObject({
      credential: "cloudflare-analytics",
    });
    const own = await send(graphql, { authorization: "Bearer mine" });
    expect(own.request?.headers.get("authorization")).toBe("Bearer mine");
    const elsewhere = await send("https://api.cloudflare.com/client/v4/accounts");
    expect(elsewhere.request?.headers.get("authorization")).toBeNull();
  });

  it("get the login for test copies by its placeholder only, whatever secrets there are", async () => {
    const scripts = "https://api.cloudflare.com/client/v4/accounts/a/workers/scripts";
    const authorization = "Bearer set-by-cloud-agents";
    const { request } = await send(`${scripts}/cloud-agents-test-a`, { authorization });
    expect(request?.headers.get("authorization")).toBe("Bearer cloudflare-deploy-value");
    const other = await send(`${scripts}/cloud-agents-test-a`, { authorization: "Bearer own" });
    expect(other.request?.headers.get("authorization")).toBe("Bearer own");
  });

  it("report a missing managed login without forwarding the placeholder or trying another credential", async () => {
    control.secret.mockResolvedValueOnce(undefined);
    const note = await wranglerDiagnostic(
      "npx wrangler whoami",
      {
        output: [{ type: "text", text: "You are not authenticated. Please run `wrangler login`." }],
      },
      "a",
      async (probe) => {
        const { request, response } = await send(probe);
        expect(request).toBeUndefined();
        expect(response.status).toBe(403);
        return response;
      },
    );
    expect(control.recordEgress.mock.calls[0]?.[0]).toMatchObject({ allowed: false, status: 403 });
    expect(note?.diagnostics?.[0]?.message).toContain("Add key → Cloudflare deploys");
    expect(note?.diagnostics?.[0]?.message).not.toContain("set-by-cloud-agents");
  });

  it("check multipart uploads before forwarding them with the deploy login", async () => {
    const script =
      "https://api.cloudflare.com/client/v4/accounts/a/workers/scripts/cloud-agents-test-example";
    const upload = (bucket: string) => {
      const body = new FormData();
      body.set(
        "metadata",
        JSON.stringify({ bindings: [{ name: "FILES", type: "r2_bucket", bucket_name: bucket }] }),
      );
      body.set("index.js", new File(["export default {}"], "index.js"));
      return send(
        new Request(script, {
          method: "PUT",
          body,
          headers: { authorization: "Bearer set-by-cloud-agents" },
        }),
      );
    };
    const denied = await upload("cloud-agents-files");
    expect(denied.request).toBeUndefined();
    expect(denied.response.status).toBe(403);
    expect(await denied.response.text()).toContain("FILES");
    expect(control.recordEgress.mock.calls[0]?.[0]).toMatchObject({ allowed: false });
    const accepted = await upload("cloud-agents-test-files");
    expect(accepted.request?.headers.get("authorization")).toBe("Bearer cloudflare-deploy-value");
    expect((await accepted.request?.formData())?.get("metadata")).toContain(
      "cloud-agents-test-files",
    );
    expect(control.recordEgress.mock.calls[1]?.[0]).toMatchObject({
      credential: "cloudflare-deploy",
    });
    await vi.waitFor(() => expect(control.recordTestCopy).toHaveBeenCalledTimes(1));
    expect(control.recordTestCopy.mock.calls[0]?.[1]).toBe("cloud-agents-test-example");
  });

  it("end what a test copy was lent once it is deleted, by its name or its ID", async () => {
    const root = "https://api.cloudflare.com/client/v4/accounts/a/workers";
    const id = "a".repeat(32);
    const remove = async (path: string, status: number, name: string) => {
      control.revokeLentLogin.mockClear();
      const request = new Request(`${root}/${path}`, {
        method: "DELETE",
        headers: { authorization: "Bearer set-by-cloud-agents" },
      });
      const { response } = await send(request, {}, {}, async (sent) =>
        sent.method === "DELETE"
          ? new Response(null, { status })
          : Response.json({ success: true, result: { name } }),
      );
      expect(response.status).toBe(status);
      return control.revokeLentLogin.mock.calls;
    };
    const copy = "cloud-agents-test-example";
    expect(await remove(`scripts/${copy}`, 200, copy)).toEqual([[copy]]);
    expect(await remove(`workers/${id}`, 200, copy)).toEqual([[copy]]);
    expect(await remove(`workers/${id}`, 500, copy)).toEqual([]);
    expect(await remove(`workers/${id}`, 200, "other")).toEqual([]);
    expect(await remove(`scripts/${copy}/secrets/A`, 200, copy)).toEqual([]);
  });

  it("fail when Control can't say which secrets there are", async () => {
    control.agentSecretHosts.mockRejectedValue(new Error("reset"));
    const { request, response } = await send("https://api.pay.example/v1/");
    expect(request).toBeUndefined();
    expect(response.status).toBe(502);
  });

  it("restricts Workers Builds secrets to reads and retries", async () => {
    const builds = [
      {
        name: "CLOUDFLARE_BUILDS_TOKEN",
        value: "builds-secret",
        updatedAt: 1,
        use: parseSecretUse({
          kind: "proxy",
          hosts: ["api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/builds/"],
        }),
      },
    ];
    control.agentSecretHosts.mockResolvedValue(secretHosts(builds));
    control.agentSecretHeaders.mockImplementation(async (_, host, path) =>
      secretHeaders(builds, { host, path }),
    );
    const base =
      "https://api.cloudflare.com/client/v4/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/builds";
    const read = await send(`${base}/workers/cloud-agents/builds`);
    expect(read.response.status).toBe(200);
    expect(read.request?.headers.get("authorization")).toBe("Bearer builds-secret");
    const retry = await send(new Request(`${base}/builds/build-123/retry`, { method: "POST" }));
    expect(retry.response.status).toBe(200);
    const patch = await send(
      new Request(`${base}/workers/cloud-agents`, { method: "PATCH", body: "{}" }),
    );
    expect(patch.response.status).toBe(403);
    expect(patch.request).toBeUndefined();
  });

  it.each(["api.sailresearch.com", "sailbox-api.sailresearch.com"])(
    "keeps Sailbox management credentials off guest requests to %s",
    async (host) => {
      const secrets = [
        {
          name: "SAIL_API_KEY",
          value: "account-key",
          updatedAt: 1,
          use: parseSecretUse({ kind: "proxy", hosts: [host] }),
        },
      ];
      control.agentSecretHosts.mockResolvedValue(secretHosts(secrets));
      control.agentSecretHeaders.mockImplementation(async (_, name, path) =>
        secretHeaders(secrets, { host: name, path }),
      );
      const { request, response } = await send(`https://${host}/v1/sailboxes`);
      expect(response.status).toBe(200);
      expect(request?.headers.has("authorization")).toBe(false);
    },
  );

  it("never injects E2B_API_KEY into sandbox requests to api.e2b.dev", async () => {
    const e2b = [
      {
        name: "E2B_API_KEY",
        value: "e2b-account-secret",
        updatedAt: 1,
        use: parseSecretUse({
          kind: "proxy",
          hosts: ["api.e2b.dev"],
          header: "X-API-Key: {secret}",
        }),
      },
    ];
    control.agentSecretHosts.mockResolvedValue(secretHosts(e2b));
    control.agentSecretHeaders.mockImplementation(async (_, host, path) =>
      secretHeaders(e2b, { host, path }),
    );
    const { request, response } = await send("https://api.e2b.dev/v2/sandboxes");
    expect(response.status).toBe(200);
    expect(request?.headers.get("x-api-key")).toBeNull();
    const dotted = await send("https://api.e2b.dev./v2/sandboxes");
    expect(dotted.response.status).toBe(200);
    expect(dotted.request?.headers.get("x-api-key")).toBeNull();
  });

  it("blocks unrelated sandboxes from pushing to the live service repository with the general GitHub login", async () => {
    control.agentRepo.mockResolvedValue("tmustier/other-repo");
    const push = await send(
      new Request("https://github.com/tmustier/cloud-agents.git/git-receive-pack", {
        method: "POST",
      }),
    );
    expect(push.response.status).toBe(403);
    expect(push.request).toBeUndefined();
    const refPatch = await send(
      new Request("https://api.github.com/repos/tmustier/cloud-agents/git/refs/heads/release", {
        method: "PATCH",
        body: "{}",
      }),
    );
    expect(refPatch.response.status).toBe(403);
    expect(refPatch.request).toBeUndefined();
    const encodedPatch = await send(
      new Request("https://api.github.com/repos/tmustier/%63loud-agents/git/refs/heads/release", {
        method: "PATCH",
        body: "{}",
      }),
    );
    expect(encodedPatch.response.status).toBe(403);
    expect(encodedPatch.request).toBeUndefined();
    const encodedPush = await send(
      new Request("https://github.com/tmustier/%63loud-agents.git/git-receive-pack", {
        method: "POST",
      }),
    );
    expect(encodedPush.response.status).toBe(403);
    expect(encodedPush.request).toBeUndefined();
    const read = await send("https://api.github.com/repos/tmustier/cloud-agents");
    expect(read.response.status).toBe(200);
    control.agentRepo.mockResolvedValue("tmustier/cloud-agents");
    const ownPush = await send(
      new Request("https://github.com/tmustier/cloud-agents.git/git-receive-pack", {
        method: "POST",
      }),
    );
    expect(ownPush.response.status).toBe(200);
    expect(ownPush.request?.headers.get("authorization")).toMatch(/^Basic /);
  });
});

describe("a sandbox's environment", () => {
  const url = "https://environment.cloud-agents.internal/";

  it("comes from Egress, also without internet access, and never leaves for the internet", async () => {
    const { request, response } = await send(url, {}, { allowedDomains: [] });
    expect(request).toBeUndefined();
    expect(await response.text()).toBe(
      "export PAY='added-by-egress'\nexport PLAIN='plain-value'\n",
    );
  });

  it("does not print environment secrets for a mistyped internal URL", async () => {
    for (const path of ["model/", "models"]) {
      const { response } = await send(url + path);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("plain-value");
    }
  });

  it("is refused to pages in Chrome and over HTTP", async () => {
    const refused: Array<[string, Record<string, string>?]> = [
      [url, { "sec-fetch-site": "none" }],
      [url, { origin: "https://evil.example" }],
      [url.replace("https", "http")],
    ];
    for (const [address, headers] of refused) {
      const { request, response } = await send(address, headers);
      expect(request).toBeUndefined();
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("plain-value");
    }
  });

  it("trades a ticket for what is typed into a page, but not for a page in Chrome", async () => {
    const card = { card: { number: "4242424242424242" } };
    control.redeemTypedSecret.mockImplementation(async (_agent, ticket) =>
      ticket === "ticket-1" ? card : undefined,
    );
    const traded = await send(`${url}typed/ticket-1`, {}, { agentId: "typing" });
    expect(traded.request).toBeUndefined();
    expect(await traded.response.json()).toEqual(card);
    expect(traded.response.headers.get("cache-control")).toBe("no-store");
    expect(control.redeemTypedSecret).toHaveBeenCalledWith("typing", "ticket-1");
    expect((await send(`${url}typed/other`)).response.status).toBe(404);
    control.redeemTypedSecret.mockClear();
    const page = await send(`${url}typed/ticket-1`, { "sec-fetch-site": "cross-site" });
    expect(page.response.status).toBe(403);
    expect(control.redeemTypedSecret).not.toHaveBeenCalled();
  });
});
