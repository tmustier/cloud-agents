import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "../src/parse.ts";
import { NOT_LOADED } from "../src/rare-tools.ts";

type Turn = { text?: string; call?: { name: string; input: JsonObject }; stopReason?: string };

const CALL = /^\/([\w-]+) (\{.*\})$/gm;
const REACT = /^\/react (\S+)$/m;
const REFUSE = /^\/refuse (\{.*\})$/m;
// agent-default (not a user rule): 2026-12-28 — slow enough to see an answer arrive, for a message that says "slowly".
const SLOW_WORD_MS = 30;

/**
 * Stands in for Anthropic's Messages API. A message's lines such as `/bash {"command":"ls"}` are the tools the model
 * calls, one per turn; then it answers with what the last one returned. Without any, it repeats the message. The line
 * `/refuse {"times":3,"status":429}` has it refuse that many requests first, as Anthropic does over a rate limit, which
 * `"after":90` says lasts that many seconds more. `"summary":true` targets the summarizer, `"until":"rain"` holds the refusal until
 * `POST /offline/release` with `{"name":"rain"}`.
 * After `/cached` the conversation says it was read from the prompt cache, and after `/forgotten` that it was written there
 * again. After `/quiet` it has nothing to say. `/react 👍` is all it says, or all it says before the first tool it calls.
 */
export async function answerModel(request: Request): Promise<Response> {
  const body: unknown = await request.json();
  if (!isJsonObject(body) || !Array.isArray(body["messages"])) {
    return Response.json({ type: "error", error: { type: "not_found_error" } }, { status: 404 });
  }
  if (body["thread"] !== undefined) {
    // The client then sends the whole conversation each time.
    const message = "thread: Extra inputs are not permitted";
    const error = { type: "invalid_request_error", message };
    return Response.json({ type: "error", error }, { status: 400 });
  }
  const refusal = await refusalOf(body["messages"]);
  if (refusal !== undefined) {
    return refusal;
  }
  const turn =
    observed(body["messages"]) ??
    named(body["messages"]) ??
    refreshed(body["messages"]) ??
    judged(body["messages"], JSON.stringify(body["system"] ?? "")) ??
    suggested(body["messages"]) ??
    sorted(body["messages"]) ??
    told(body) ??
    nextTurn(body["messages"], body["tools"]);
  const wordMs = /slowly/i.test(JSON.stringify(body["messages"])) ? SLOW_WORD_MS : 0;
  const cache = body["messages"]
    .flatMap(blocks)
    .flatMap((block) => textOf(block).match(/^\/(?:cached|forgotten)$/gm) ?? [])
    .at(-1);
  return new Response(events(String(body["model"]), turn, wordMs, cache), {
    headers: {
      "content-type": "text/event-stream",
      "anthropic-ratelimit-unified-7d-utilization": "0.4",
      "anthropic-ratelimit-unified-7d-reset": String(Math.floor(Date.now() / 1000) + 86_400),
    },
  });
}

const refused = new Map<string, number>();
// agent-default (not a user rule): 2026-12-31 — how often a held refusal looks whether it may go.
const HELD_LOOK_MS = 20;
const released = new Set<string>();

export function release(name: string): void {
  released.add(name);
}

const reached = new Map<string, number>();

/** Has `whileHeld(name)` wait from now on until `name` is released, and says how many calls wait or waited there. */
export function hold(name: string): number {
  const calls = reached.get(name) ?? 0;
  reached.set(name, calls);
  return calls;
}

export async function whileHeld(name: string): Promise<void> {
  const calls = reached.get(name);
  if (calls === undefined) {
    return;
  }
  reached.set(name, calls + 1);
  while (!released.has(name)) {
    await scheduler.wait(HELD_LOOK_MS);
  }
}

async function refusalOf(messages: ReadonlyArray<unknown>): Promise<Response | undefined> {
  const asked =
    messages
      .flatMap(blocks)
      .map(textOf)
      .findLast((text) => REFUSE.test(text)) ?? "";
  const line = REFUSE.exec(asked)?.[1];
  if (line === undefined) {
    return undefined;
  }
  const { times, status, after, summary, until } = parseJsonObject(line);
  if (summary === true && !asked.includes("<conversation>")) {
    return undefined;
  }
  const before = refused.get(asked) ?? 0;
  if (typeof times !== "number" || before >= times) {
    return undefined;
  }
  refused.set(asked, before + 1);
  while (typeof until === "string" && !released.has(until)) {
    // A promise that another request resolves can't be awaited in workerd.
    await scheduler.wait(HELD_LOOK_MS);
  }
  const error =
    status === 429
      ? {
          type: "rate_limit_error",
          message: "This request would exceed your account's rate limit. Please try again later.",
        }
      : { type: "invalid_request_error", message: "This request is not allowed." };
  return Response.json(
    { type: "error", error, request_id: `req_${before}` },
    {
      status: Number(status),
      headers: typeof after === "number" ? { "retry-after": String(after) } : {},
    },
  );
}

/** What a model that watches an agent finds: stuck after the same call five times, hung on a `sleep 600` that would leave late.txt. */
function observed(messages: ReadonlyArray<unknown>): Turn | undefined {
  const [asked] = messages.flatMap(blocks).map(textOf);
  const activity = /<activity>\n([\s\S]*)\n<\/activity>/.exec(asked ?? "")?.[1];
  if (activity === undefined) {
    return undefined;
  }
  const [, live = ""] = activity.split("Tools running right now");
  if (live.includes("sleep 600 && touch late.txt")) {
    return { text: "HUNG: it only sleeps, go on without it" };
  }
  const calls = activity.match(/^Agent ran tool .*$/gm) ?? [];
  const isStuck = calls.some((call) => calls.filter((other) => other === call).length >= 5);
  return { text: isStuck ? "STUCK: it makes the same call again and again" : "OK" };
}

/** The name in a first message that says "This is about …"; others get none, as a model may leave it out. */
const titleIn = (first: string | undefined): string | undefined =>
  /^This is about (.+?)\./.exec(first ?? "")?.[1];

/** How a model names an agent that begins, unless its first message says "Unnamed at first". */
function named(messages: ReadonlyArray<unknown>): Turn | undefined {
  const [asked = ""] = messages.flatMap(blocks).map(textOf);
  const first = /^<first_message>\n([\s\S]*)\n<\/first_message>$/.exec(asked)?.[1];
  if (first === undefined) {
    return undefined;
  }
  const title = first.includes("Unnamed at first") ? undefined : titleIn(first);
  return { text: JSON.stringify({ title: title ?? "" }) };
}

/** What a model says when refreshing a prior status line after a quiet webhook wake. */
function refreshed(messages: ReadonlyArray<unknown>): Turn | undefined {
  const [asked = ""] = messages.flatMap(blocks).map(textOf);
  const previous = /<previous_status>\n([\s\S]*)\n<\/previous_status>/.exec(asked)?.[1];
  const update = /<update>\n([\s\S]*)\n<\/update>/.exec(asked)?.[1];
  if (previous === undefined || update === undefined) {
    return undefined;
  }
  const status =
    update.includes("All checks passed") && /building/i.test(previous)
      ? previous.replace(/building[^,]*/i, "checks passed")
      : previous;
  return { text: JSON.stringify({ status }) };
}

/**
 * What a model says of an ended run: that an answer with a question mark at its end asks, that an open one stays open, and
 * that one about what is still running is a note on the way.
 */
function judged(messages: ReadonlyArray<unknown>, system: string): Turn | undefined {
  const [asked = ""] = messages.flatMap(blocks).map(textOf);
  const answer = /<answer>\n([\s\S]*)\n<\/answer>/.exec(asked)?.[1];
  const needsAnswer = answer?.endsWith("?") === true;
  if (
    answer === undefined ||
    (!needsAnswer && !asked.includes("<open_question>") && !/building|still running/i.test(answer))
  ) {
    return undefined;
  }
  const first = /<first_message>\n([\s\S]*)\n<\/first_message>/.exec(asked)?.[1];
  const title = titleIn(first);
  return {
    text: JSON.stringify({
      title,
      status: answer,
      needsAnswer,
      yesNo: needsAnswer,
      stillOpen: true,
      ...(system.includes("midway: ") && { midway: answer.includes("still running") }),
    }),
  };
}

/** What a model that writes the owner's next messages offers: more of an answer that says what is left open. */
function suggested(messages: ReadonlyArray<unknown>): Turn | undefined {
  const [asked = ""] = messages.flatMap(blocks).map(textOf);
  const answer = /<last_answer>\n([\s\S]*)\n<\/last_answer>/.exec(asked)?.[1];
  if (answer === undefined) {
    return undefined;
  }
  const left = /Left open: ([^.]+)\./.exec(answer)?.[1];
  const replies = left === undefined ? [] : [`now do ${left} too`, `why is ${left} left open?`];
  return { text: JSON.stringify({ replies }) };
}

/**
 * How a model sorts "Things: One. Two. Three?": what has a thread's name in it goes to that thread, a question is about
 * them all, and the rest starts new ones; and what it answers to a question about threads.
 */
function sorted(messages: ReadonlyArray<unknown>): Turn | undefined {
  const [asked = ""] = messages.flatMap(blocks).map(textOf);
  const threads = (/^<threads>\n([\s\S]*?)\n<\/threads>/m.exec(asked)?.[1] ?? "")
    .split("\n")
    .map((line) => /^\d+\. (.*?)(?: \(.*?\))? \| /.exec(line)?.[1] ?? "");
  if (/^<question>$/m.test(asked)) {
    return { text: JSON.stringify({ answer: "The first one is on it.", threads: ["1"] }) };
  }
  const message = /^<message>\n([\s\S]*)\n<\/message>$/m.exec(asked)?.[1];
  if (message === undefined || !asked.startsWith("<projects>")) {
    return undefined;
  }
  const said = /^Things: ([\s\S]*)$/.exec(message)?.[1];
  if (said === undefined) {
    return { text: "Unsorted" };
  }
  const parts = said.split(/(?<=[.?]) /).map((words) => {
    const at = threads.findIndex((name) => name !== "" && words.includes(name));
    return {
      begins: [words],
      to: at !== -1 ? String(at + 1) : words.endsWith("?") ? "ask" : "new",
      project: "",
      name: words.replace(/\.$/, ""),
      files: [],
      about: [],
    };
  });
  return { text: JSON.stringify({ parts }) };
}

/** `/told It also stops` has it repeat the latest sentence that begins so, of its instructions and their updates. */
function told({ system, messages }: JsonObject): Turn | undefined {
  // An update of its instructions is a message of its own, beside the one that it is sent with.
  const all = Array.isArray(messages) ? messages.filter(isJsonObject) : [];
  const answered = all.findLastIndex((message) => message["role"] === "assistant");
  const texts = [...blocks({ content: system }), ...all.flatMap(blocks)].map(textOf);
  const begins = all
    .slice(answered + 1)
    .flatMap(blocks)
    .map((block) => /^\/told (.+)$/m.exec(textOf(block))?.[1])
    .findLast((one) => one !== undefined);
  if (begins === undefined) {
    return undefined;
  }
  const said = texts
    .filter((text) => !text.includes(`/told ${begins}`))
    .flatMap((text) => text.split(/(?<=\.) |\n/))
    .findLast((sentence) => sentence.startsWith(begins));
  return { text: `Told: ${said ?? "nothing"}` };
}

/** What the model does next in a conversation given as Anthropic's `messages`. */
export function nextTurn(messages: ReadonlyArray<unknown>, tools?: unknown): Turn {
  const together: Array<string> = [];
  let fresh = true;
  let asked = "";
  let called = 0;
  let returned: string | undefined;
  for (const message of messages) {
    const isUser = isJsonObject(message) && message["role"] === "user";
    if (isJsonObject(message) && message["role"] === "assistant") {
      fresh = true;
    }
    for (const block of blocks(message)) {
      if (block["type"] === "tool_use") {
        called++;
      } else if (block["type"] === "tool_result") {
        returned = blocks(block).map(textOf).join("\n");
        if (returned.includes(NOT_LOADED)) {
          called--;
        }
      } else if (isUser && textOf(block) !== "") {
        asked = textOf(block);
        if (fresh) {
          together.length = 0;
          fresh = false;
        }
        together.push(asked);
        called = 0;
        returned = undefined;
      }
    }
  }
  const calls = [...asked.replace(REFUSE, "").matchAll(CALL)];
  const [, name, input] = calls[called] ?? [];
  const reaction = called === 0 ? REACT.exec(asked)?.[1] : undefined;
  if (name !== undefined && input !== undefined) {
    return { text: reaction ?? `I'll use ${name}.`, call: { name, input: parseJsonObject(input) } };
  }
  if (reaction !== undefined) {
    return { text: reaction };
  }
  const offered = /^\/offered (.+)$/m.exec(asked)?.[1]?.split(" ");
  if (offered !== undefined && Array.isArray(tools)) {
    const found = tools
      .filter(isJsonObject)
      .filter((tool) => offered.includes(String(tool["name"])));
    return { text: `Offered: ${JSON.stringify(found)}` };
  }
  const reply = /^\/reply (".*")$/m.exec(asked)?.[1];
  if (reply !== undefined) {
    return { text: String(JSON.parse(reply)) };
  }
  if (/^\/cutoff$/m.test(asked)) {
    return { text: "Half a reply before the limit", stopReason: "max_tokens" };
  }
  if (/^\/quiet$/m.test(asked)) {
    return { text: "NO_REPLY" };
  }
  return {
    text:
      returned === undefined
        ? `You said: ${together.join("\nYou said: ")}`
        : `It returned: ${returned}`,
  };
}

function blocks(of: unknown): Array<JsonObject> {
  const content = isJsonObject(of) ? of["content"] : undefined;
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return Array.isArray(content) ? content.filter(isJsonObject) : [];
}

function textOf(block: JsonObject): string {
  return typeof block["text"] === "string" ? block["text"] : "";
}

function events(
  model: string,
  { text, call, stopReason }: Turn,
  wordMs: number,
  cache: string | undefined,
): ReadableStream<Uint8Array> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (type: string, data: JsonObject) =>
    writer.write(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
  const block = async (
    index: number,
    content_block: JsonObject,
    deltas: ReadonlyArray<JsonObject>,
  ) => {
    await send("content_block_start", { index, content_block });
    for (const delta of deltas) {
      await send("content_block_delta", { index, delta });
      if (wordMs > 0) {
        await scheduler.wait(wordMs);
      }
    }
    await send("content_block_stop", { index });
  };
  const write = async () => {
    const usage = {
      input_tokens: 10,
      output_tokens: 10,
      ...(cache === "/cached" && { cache_read_input_tokens: 20_000 }),
      ...(cache === "/forgotten" && { cache_creation_input_tokens: 20_000 }),
    };
    const id = crypto.randomUUID();
    await send("message_start", {
      message: { id: `msg_${id}`, type: "message", role: "assistant", model, content: [], usage },
    });
    const words = (text ?? "").match(/\s*\S+/g) ?? [];
    await block(
      0,
      { type: "text", text: "" },
      words.map((word) => ({ type: "text_delta", text: word })),
    );
    if (call !== undefined) {
      const tool = { type: "tool_use", id: `toolu_${id}`, name: call.name, input: {} };
      const json = JSON.stringify(call.input);
      const parts = wordMs > 0 ? (json.match(/.{1,128}/gsu) ?? []) : [json];
      await block(
        1,
        tool,
        parts.map((partial_json) => ({ type: "input_json_delta", partial_json })),
      );
    }
    const stop_reason = stopReason ?? (call === undefined ? "end_turn" : "tool_use");
    await send("message_delta", { delta: { stop_reason, stop_sequence: null }, usage });
    await send("message_stop", {});
    await writer.close();
  };
  // The reader leaves when the agent is stopped.
  void write().catch(() => {});
  return readable;
}

/** `/limit 3` has it refuse that many requests first, as ChatGPT does once a plan is used up. */
function codexRefusalOf(input: string): Response | undefined {
  const times = Number(/\/limit (\d+)/.exec(input)?.[1] ?? 0);
  const before = refused.get(input) ?? 0;
  if (before >= times) {
    return undefined;
  }
  refused.set(input, before + 1);
  const error = {
    type: "usage_limit_reached",
    message: "The usage limit has been reached",
    plan_type: "pro",
    resets_at: Math.round(Date.now() / 1000) + 3,
  };
  return Response.json({ error }, { status: 429 });
}

/** A Codex SSE answer that reports the tier and sequence of efforts the request actually sent. */
export async function answerCodex(request: Request): Promise<Response> {
  const body = parseJsonObject(await request.text());
  const refusal = codexRefusalOf(JSON.stringify(body["input"]));
  if (refusal !== undefined) {
    return refusal;
  }
  const input = Array.isArray(body["input"]) ? body["input"].filter(isJsonObject) : [];
  const updates = input.filter((item) => item["type"] === "configuration_update");
  const efforts = [body, ...updates].flatMap((item) => {
    const reasoning = item["reasoning"];
    return isJsonObject(reasoning) ? [String(reasoning["effort"])] : [];
  });
  const voice = input
    .flatMap(({ content }) => (Array.isArray(content) ? content.filter(isJsonObject) : []))
    .find((part) => part["type"] === "input_audio")?.["audio_url"];
  const prefix = "data:audio/wav;base64,";
  const text =
    typeof voice === "string" && voice.startsWith(prefix)
      ? `Native audio: ${atob(voice.slice(prefix.length)).length} bytes`
      : `Tier: ${String(body["service_tier"] ?? "standard")}; efforts: ${efforts.join(" → ")}`;
  const item = {
    type: "message",
    role: "assistant",
    id: `msg_${crypto.randomUUID()}`,
    content: [{ type: "output_text", text }],
  };
  const events = [
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { status: "completed", output: [item] } },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: {
      "content-type": "text/event-stream",
    },
  });
}
