import { zstdDecompressSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Egress, fake, objects } from "./node-worker";
import type { Agent, Control } from "./node-worker";
import { chatGptSignIn } from "./chatgpt";
import type { EgressProps } from "../src/egress";
import { parseJsonObject } from "../src/parse";

const endpoint = "https://environment.cloud-agents.internal/model";
const call = { model: "openai-codex/gpt-6.3-astra", prompt: "read this" };
const image = { mimeType: "image/jpeg", data: "/9j/AAAA" };
const anthropic = "anthropic/claude-opus-5-6";
const key = "sk-ant-oat-very-private";
const credential = vi.fn(async (_owner: string, id: string) =>
  id === "openai-codex" ? chatGptSignIn().read(id) : { type: "api_key", key },
);
const recordDirectUsage = vi.fn(async () => {});
const keepPlanLimits = vi.fn(async () => {});
function sandbox(props: Partial<EgressProps> = {}) {
  const ctx = fake<ExecutionContext<EgressProps>>({
    props: { agentId: "child", owner: "river", target: "sandbox", ...props },
    waitUntil() {},
  });
  objects.Control.getByName.mockReturnValue(
    fake<Control>({
      credential,
      keepPlanLimits,
      ownProviders: async () => ({
        signedIn: ["anthropic", "openai-codex", "antigravity", "opencode-go"],
        custom: [],
        allowed: { "openai-codex": ["gpt-6.3-astra"] },
        catalogues: {},
      }),
    }),
  );
  objects.Agent.getByName.mockReturnValue(fake<Agent>({ recordDirectUsage }));
  return new Egress(ctx, fake<Env>({ OWNER: "river" }));
}

const post = (value: unknown, props?: Partial<EgressProps>) =>
  sandbox(props).fetch(new Request(endpoint, { method: "POST", body: JSON.stringify(value) }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("lists only connected, permitted, directly callable models, without sign-ins", async () => {
  const list = await sandbox().fetch(new Request(endpoint));
  const body = await list.text();
  expect(body).toContain(call.model);
  expect(body).toContain(anthropic);
  expect(body).not.toContain("gpt-6.2");
  expect(body).not.toContain("antigravity");
  expect(body).not.toContain("https:");
  expect(credential).not.toHaveBeenCalled();
});

it("rejects pages, altered URLs and non-sandbox callers", async () => {
  for (const [address, headers, props] of [
    [endpoint.replace("https:", "http:"), {}, {}],
    [endpoint + "?x", {}, {}],
    [endpoint, { origin: "https://elsewhere" }, {}],
    [endpoint, { "sec-fetch-site": "none" }, {}],
    [endpoint, {}, { agentId: "" }],
    [endpoint, {}, { target: "github" }],
  ] as const) {
    const response = await sandbox(props).fetch(new Request(address, { headers }));
    expect(response.status).toBe(403);
  }
  expect(objects.Control.getByName).not.toHaveBeenCalled();
});

it("does not let the caller supply model settings, sign-ins, addresses, tools or history", async () => {
  for (const bad of [
    { model: "antigravity/default" },
    { model: "openai-codex/gpt-6.2-astra" },
    { model: "github/x" },
    { model: "anthropic/not-listed" },
    { baseUrl: "https://evil.test" },
    { headers: {} },
    { tools: [] },
    { messages: [] },
    { systemPrompt: "no" },
    { maxTokens: 0 },
    { maxTokens: 1.2 },
    { thinking: "off" },
    { images: [{ ...image, data: "https://example.org/" }] },
  ]) {
    expect((await post({ ...call, ...bad })).status).toBe(400);
  }
  expect(credential).not.toHaveBeenCalled();
});

it("respects the sandbox domain list", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const result = await post(call, { allowedDomains: [] });
  expect(result.status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

it("sends exactly one user message, with images in order, and books usage, not the conversation", async () => {
  const item = {
    type: "message",
    role: "assistant",
    id: "msg_1",
    content: [{ type: "output_text", text: "hello" }],
  };
  const events = [
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        status: "completed",
        output: [item],
        usage: { input_tokens: 41, output_tokens: 3, total_tokens: 44 },
      },
    },
  ];
  const sent: Array<string> = [];
  const send: typeof fetch = async (_input, init) => {
    const bytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
    sent.push(
      new TextDecoder().decode(
        new Headers(init?.headers).get("content-encoding") === "zstd"
          ? zstdDecompressSync(bytes)
          : bytes,
      ),
    );
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
      headers: {
        "content-type": "text/event-stream",
        "x-codex-primary-used-percent": "20",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-at": "2000000000",
      },
    });
  };
  vi.stubGlobal("fetch", send);
  const result = await post({
    ...call,
    images: [image, { ...image, data: "/9j/BBBB" }],
    maxTokens: 128,
    thinking: "low",
  });
  expect(await result.json()).toMatchObject({
    model: call.model,
    text: "hello",
    stopReason: "stop",
    usage: { input: 41, output: 3, totalTokens: 44, cost: { total: expect.any(Number) } },
    limits: { windows: [{ used: 0.2, hours: 5 }] },
  });
  expect(sent).toHaveLength(1);
  const body = parseJsonObject(sent[0] ?? "");
  expect(body).toMatchObject({
    input: [
      {
        role: "user",
        content: [
          { text: call.prompt },
          { image_url: "data:image/jpeg;base64,/9j/AAAA" },
          { image_url: "data:image/jpeg;base64,/9j/BBBB" },
        ],
      },
    ],
    max_output_tokens: 128,
    reasoning: { effort: "low" },
  });
  expect(body).not.toHaveProperty("tools");
  expect(body).not.toHaveProperty("instructions");
  expect(credential).toHaveBeenCalledWith("river", "openai-codex");
  expect(keepPlanLimits).toHaveBeenCalledOnce();
  expect(objects.Agent.getByName).toHaveBeenCalledWith("child");
  expect(recordDirectUsage).toHaveBeenCalledWith(
    { provider: "openai-codex", id: "gpt-6.3-astra" },
    expect.objectContaining({ totalTokens: 44 }),
  );
});

it("returns Codex quota details and retry time, without retrying", async () => {
  const error = { error: { type: "usage_limit_reached", resets_at: 2_000_000_000 } };
  const fetch = vi.fn(async () =>
    Response.json(error, { status: 429, headers: { "retry-after": "90" } }),
  );
  vi.stubGlobal("fetch", fetch);
  const result = await post(call);
  expect(result.status).toBe(429);
  expect(result.headers.get("retry-after")).toBe("90");
  expect(await result.json()).toMatchObject({ status: 429, error, retryAfter: "90" });
  expect(fetch).toHaveBeenCalledOnce();
});

it("adds only Claude's mandatory OAuth identity and keeps the credential out of errors", async () => {
  let sent = "";
  const send: typeof fetch = async (_input, init) => {
    sent = await new Response(init?.body).text();
    return Response.json({ error: { message: `bad key: ${key}` } }, { status: 400 });
  };
  vi.stubGlobal("fetch", send);
  const result = await post({ ...call, model: anthropic });
  const body = parseJsonObject(sent);
  expect(body["system"]).toEqual([
    { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
  ]);
  expect(body).not.toHaveProperty("tools");
  expect(body["messages"]).toMatchObject([
    { role: "user", content: [{ type: "text", text: call.prompt }] },
    { role: "system", content: [], output_config: { effort: "high" } },
  ]);
  expect(result.status).toBe(400);
  expect(await result.text()).not.toContain(key);
});

it("gives each OpenCode Go request an independent routing session", async () => {
  const sessions = new Set<string | null>();
  const send: typeof fetch = async (input, init) => {
    sessions.add(new Request(input, init).headers.get("x-opencode-session"));
    return Response.json({ error: "unavailable" }, { status: 503 });
  };
  vi.stubGlobal("fetch", send);
  const argon = { ...call, model: "opencode-go/gemini-4-argon" };
  await Promise.all([post(argon), post(argon)]);
  expect(sessions.has(null)).toBe(false);
  expect(sessions.size).toBe(2);
});
