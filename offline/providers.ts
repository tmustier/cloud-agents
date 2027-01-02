import { setTimeout as sleep } from "node:timers/promises";
import { crc32 } from "node:zlib";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { answerRadiusArtifacts } from "./artifacts.ts";
import { nextTurn } from "./model.ts";

const GATEWAY = "https://models.example.test/v1";
const KEY = "offline-key";

/** xAI and Radius as they sign a person in: a code to type elsewhere, which nobody has typed at the first look. */
function signIn(url: string) {
  let looks = 0;
  return {
    device: () => {
      looks = 0;
      return Response.json({
        device_code: "device",
        user_code: "OFF-LINE",
        verification_uri: url,
        expires_in: 600,
        interval: 1,
      });
    },
    token: () =>
      looks++ === 0
        ? Response.json({ error: "authorization_pending" }, { status: 400 })
        : Response.json({ access_token: KEY, refresh_token: "again", expires_in: 3600 }),
  };
}

const xai = signIn("https://accounts.x.ai/device");
const radius = signIn("https://radius.earendil.com/pair");

const stream = (events: ReadonlyArray<unknown>) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

/** AWS's stream: each event in a frame of its own, with its length, its headers and two checksums. */
function awsStream(events: ReadonlyArray<readonly [type: string, body: unknown]>): Response {
  const frames = events.map(([type, body]) => {
    const headers = Buffer.concat(
      Object.entries({
        ":message-type": "event",
        ":event-type": type,
        ":content-type": "application/json",
      }).map(([name, value]) => {
        const length = Buffer.alloc(3);
        length.writeUInt8(7);
        length.writeUInt16BE(value.length, 1);
        return Buffer.concat([
          Buffer.from([name.length]),
          Buffer.from(name),
          length,
          Buffer.from(value),
        ]);
      }),
    );
    const payload = Buffer.from(JSON.stringify(body));
    const prelude = Buffer.alloc(12);
    prelude.writeUInt32BE(headers.length + payload.length + 16);
    prelude.writeUInt32BE(headers.length, 4);
    prelude.writeUInt32BE(crc32(prelude.subarray(0, 8)), 8);
    const message = Buffer.concat([prelude, headers, payload]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(message));
    return Buffer.concat([message, sum]);
  });
  return new Response(Buffer.concat(frames), {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
}

const usage = {
  input: 10,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 20,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** An answer of OpenAI's Responses API. */
function responses(text: string): Response {
  const item = {
    type: "message",
    role: "assistant",
    id: "msg_offline",
    content: [{ type: "output_text", text }],
  };
  return stream([
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { status: "completed", output: [item] } },
  ]);
}

const meter = (percent: number, hours: number) => ({
  status: "ok",
  percent,
  resetsAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
});

/** Stands in for xAI, Azure, Amazon Bedrock, for the Radius gateway and for a provider of the owner's own, each of which says who answers. */
export async function answerProviders(request: Request): Promise<Response> {
  const { host, pathname } = new URL(request.url);
  const at = `${host}${pathname}`;
  if (at === "auth.x.ai/oauth2/device/code") {
    return xai.device();
  }
  if (at === "auth.x.ai/oauth2/token") {
    return xai.token();
  }
  if (at === "openrouter.ai/api/v1/auth/keys") {
    const { code, code_verifier } = parseJsonObject(await request.text());
    return code === "offline" && typeof code_verifier === "string"
      ? Response.json({ key: KEY })
      : Response.json({ error: { message: "Invalid code" } }, { status: 403 });
  }
  if (at === "radius.pi.dev/v1/oauth/device") {
    return radius.device();
  }
  if (at === "radius.pi.dev/v1/oauth/token") {
    return radius.token();
  }
  if (host === "bedrock-runtime.eu-west-2.amazonaws.com") {
    const body = await request.text();
    const region = /Credential=OFFLINE\/\d+\/([\w-]+)\//.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    const [, model = ""] = /^\/model\/([^/]+)\/converse-stream$/.exec(pathname) ?? [];
    const text = `Bedrock says hello from ${region} as ${decodeURIComponent(model)}${body.includes('"image"') ? " with a picture" : ""}`;
    return awsStream([
      ["messageStart", { role: "assistant" }],
      ["contentBlockDelta", { contentBlockIndex: 0, delta: { text } }],
      ["contentBlockStop", { contentBlockIndex: 0 }],
      ["messageStop", { stopReason: "end_turn" }],
      ["metadata", { usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 }, metrics: {} }],
    ]);
  }
  if (host === "house.openai.azure.com" && request.headers.get("api-key") === KEY) {
    const { model } = parseJsonObject(await request.text());
    return responses(`Azure says hello as ${String(model)}`);
  }
  if (request.headers.get("authorization") !== `Bearer ${KEY}`) {
    return Response.json({ error: { message: "Wrong key" } }, { status: 401 });
  }
  if (at === "radius.pi.dev/v1/config") {
    const model = {
      id: "only-on-the-list",
      name: "Only On The List",
      reasoning: false,
      input: ["text"],
      cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 8000,
    };
    return Response.json({ baseUrl: "https://radius.pi.dev/v1", models: [model] });
  }
  if (at === "radius.pi.dev/v1/context") {
    return Response.json({ actor: { principal_id: "ada" }, organization: { id: "house" } });
  }
  if (
    host === "radius.pi.dev" &&
    (pathname.startsWith("/v1/organizations/house/artifacts") ||
      pathname === "/v1/organizations/house/settings" ||
      pathname === "/v1/organizations/house/artifact-ttl-policy" ||
      pathname === "/v1/organizations/house/artifact-visibility-policy")
  ) {
    return answerRadiusArtifacts(request);
  }
  if (at === "radius.pi.dev/v1/organizations/house/billing/membership") {
    const DAY = 86_400_000;
    // Longer than a page waits for it.
    await sleep(2500);
    return Response.json({
      tiers: [{ id: "tier_2", label: "Pro" }],
      membership: {
        current_period_start: new Date(Date.now() - 10 * DAY).toISOString(),
        current_period_end: new Date(Date.now() + 20 * DAY).toISOString(),
      },
      seats: [{ principal_id: "ada", tier: "tier_2", allowance: 42, used: 10.5 }],
    });
  }
  if (at === "cli-chat-proxy.grok.com/v1/billing") {
    const start = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const end = new Date(Date.now() + 5 * 86_400_000).toISOString();
    return Response.json({ config: { creditUsagePercent: 36, currentPeriod: { start, end } } });
  }
  if (at === "opencode.ai/zen/go/v1/usage") {
    return Response.json({
      usage: { rolling: meter(8, 3), weekly: meter(27, 90), monthly: meter(41, 400) },
    });
  }
  if (at === "models.example.test/v1/models") {
    return Response.json({ data: [{ id: "house/model-1", context_length: 64_000 }] });
  }
  const body = parseJsonObject(await request.text());
  if (at === "radius.pi.dev/v1/messages") {
    const content = `Radius says hello as ${String(body["model"])}`;
    return stream([
      { type: "start" },
      { type: "text_start", contentIndex: 0 },
      { type: "text_delta", contentIndex: 0, delta: content },
      { type: "text_end", contentIndex: 0, content },
      { type: "done", reason: "stop", usage },
    ]);
  }
  if (at === "api.x.ai/v1/responses") {
    return responses(`Grok says hello as ${String(body["model"])}`);
  }
  if (`https://${at}` === `${GATEWAY}/chat/completions`) {
    const messages = Array.isArray(body["messages"]) ? body["messages"].filter(isJsonObject) : [];
    const told = JSON.stringify(messages[0]?.["content"] ?? "");
    const text = told.includes("You are the front door to someone's threads")
      ? '{"parts":[{"begins":[],"to":"ask","about":[]}]}'
      : told.includes("You answer someone's question about their threads")
        ? JSON.stringify({ answer: `Answered by ${String(body["model"])}`, threads: [] })
        : nextTurn(messages).text;
    const chunk = { id: "offline", object: "chat.completion.chunk", model: body["model"] };
    return stream([
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
  }
  return Response.json({ error: { message: `${at} has no stand-in` } }, { status: 404 });
}
