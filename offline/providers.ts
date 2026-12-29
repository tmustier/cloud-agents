import { isJsonObject, parseJsonObject } from "../src/parse.ts";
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

const usage = {
  input: 10,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 20,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** Stands in for xAI, for the Radius gateway and for a provider of the owner's own, each of which says who answers. */
export async function answerProviders(request: Request): Promise<Response> {
  const { host, pathname } = new URL(request.url);
  const at = `${host}${pathname}`;
  if (at === "auth.x.ai/oauth2/device/code") {
    return xai.device();
  }
  if (at === "auth.x.ai/oauth2/token") {
    return xai.token();
  }
  if (at === "radius.pi.dev/v1/oauth/device") {
    return radius.device();
  }
  if (at === "radius.pi.dev/v1/oauth/token") {
    return radius.token();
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
    const text = `Grok says hello as ${String(body["model"])}`;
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
  if (`https://${at}` === `${GATEWAY}/chat/completions`) {
    const messages = Array.isArray(body["messages"]) ? body["messages"].filter(isJsonObject) : [];
    const { text } = nextTurn(messages);
    const chunk = { id: "offline", object: "chat.completion.chunk", model: body["model"] };
    return stream([
      { ...chunk, choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
      { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
  }
  return Response.json({ error: { message: `${at} has no stand-in` } }, { status: 404 });
}
