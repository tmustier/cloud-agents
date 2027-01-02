import { execFileSync } from "node:child_process";
import { inflateSync } from "node:zlib";
import { markedPng } from "./region-png";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { scheduler } from "node:timers/promises";
import { join } from "node:path";
import { createModels, normalizeContext } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
  ToolResultEntry,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { int, obj, str } from "@earendil-works/pi-schema";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  SqlImageStore,
  carriedBy,
  uncompressed,
  storedBlock,
  expandBody,
  fitImages,
  KEPT_IMAGES,
  imageBytes,
  imagesExtension,
  providerWithImages,
  readImagesSafely,
  requestLimits,
  waitForWriters,
  withImageData,
  withStoredImages,
} from "../src/images.ts";
import type { ImageStore } from "../src/images.ts";
import { audioBlock } from "../src/audio";
import { modelProvider, providerWithModes } from "../src/models.ts";
import { chunkStorage } from "./image-storage";
import { transcriptImages } from "../src/transcript-images";
import { chatGptSignIn } from "./chatgpt.ts";

/** Everything `items` gives, in order. */
async function gather<T>(items: AsyncIterable<T>): Promise<Array<T>> {
  const all: Array<T> = [];
  for await (const item of items) {
    all.push(item);
  }
  return all;
}

const IMAGE_SIZE = 1_200_000;
const COUNT = 40;

/** Image `n`: a PNG signature, then its number, so each is distinct. */
function image(n: number): string {
  return `iVBORw0KGgo${String(n).padStart(5, "0")}`.padEnd(IMAGE_SIZE, "A");
}

class MapStore implements ImageStore {
  readonly images = new Map<string, string>();
  save(id: string, data: string): void {
    this.images.set(id, data);
  }
  async *read(id: string): AsyncIterable<string> {
    const data = this.images.get(id) ?? "";
    for (let at = 0; at < data.length; at += 1_000_000) {
      yield data.slice(at, at + 1_000_000);
    }
  }
  async warm(): Promise<void> {}
  carried(_ids: Iterable<string>): void {}
}

async function whole(store: ImageStore, id: string): Promise<string> {
  return (await gather(store.read(id))).join("");
}

function imagesIn(messages: ReadonlyArray<Message>): Array<string> {
  return messages.flatMap((message) =>
    message.role === "toolResult"
      ? message.content.flatMap((block) => (block.type === "image" ? [block.data] : []))
      : [],
  );
}

function notesIn(messages: ReadonlyArray<Message>): Array<string> {
  return messages.flatMap((message) =>
    message.role === "toolResult"
      ? message.content.flatMap((block) =>
          block.type === "text" ? (/You saw image (\w+)/.exec(block.text)?.[1] ?? []) : [],
        )
      : [],
  );
}

async function open(storage: Storage, responses: Array<AssistantMessage | FauxResponseFactory>) {
  const store = new MapStore();
  const faux = fauxProvider({ models: [{ id: "faux", input: ["text", "image"] }] });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(providerWithImages(faux.provider, store));
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "test",
      tools: [
        defineTool({
          name: "read",
          description: "Reads image n.",
          parameters: obj({ n: int() }),
          execute: async ({ n }) => ({
            output: [{ type: "image", mimeType: "image/png", data: image(n) }],
          }),
        }),
      ],
    }),
  );
  registry.install(imagesExtension(store));
  const harness = await Harness.open(
    withStoredImages(storage, store),
    { models, registry },
    BACKGROUND_CONTEXT,
  );
  const model = faux.getModel();
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  return { root, store };
}

const LIMITS = requestLimits({ provider: "faux", contextWindow: 1_000_000 });

function sizeOf(images: ReadonlyArray<string>): number {
  return images.reduce((sum, ref) => sum + Number(ref.split(":")[2]), 0);
}

describe("fitImages", () => {
  const MB = 1_000_000;
  const images = (count: number) => Array.from({ length: count }, () => MB);

  it("keeps everything up to the limit, then drops to half", () => {
    expect(fitImages([images(16), []], LIMITS).leftOut).toBe(0);
    expect(fitImages([images(16), images(1), []], LIMITS).leftOut).toBe(9);
    const small = Array.from({ length: 101 }, () => 1);
    expect(fitImages([small.slice(1)], LIMITS).leftOut).toBe(0);
    expect(fitImages([small], LIMITS).leftOut).toBe(51);
  });

  it("keeps as many for GPT as for Claude, as each time images go its prompt cache is lost", () => {
    const gpt = requestLimits({ provider: "openai-codex", contextWindow: 272_000 });
    expect(gpt).toEqual(KEPT_IMAGES);
    expect(fitImages([images(90), []], gpt).leftOut).toBe(0);
    expect(fitImages([images(91), []], gpt).leftOut).toBe(46);
  });

  it("leaves out the same images while more arrive, until the limit is passed again", () => {
    const steps = Array.from({ length: 60 }, () => images(1));
    const counts = steps.map((_, index) => fitImages(steps.slice(0, index + 1), LIMITS).leftOut);
    expect(new Set(counts).size).toBeLessThan(8);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it("tells images that never fitted, or are not answered yet, from ones the model saw", () => {
    const { leftOut, seen } = fitImages([images(4), images(20), []], LIMITS);
    expect(leftOut).toBeGreaterThan(4);
    expect([0, 1, 2, 3].every((index) => seen.has(index))).toBe(true);
    expect(seen.has(4)).toBe(false);
    expect(seen.has(23)).toBe(true);
    expect(fitImages([images(20)], LIMITS).seen.size).toBe(0);
  });
});

const anthropic = (data: string) => ({
  text: "déjà",
  source: { type: "base64", media_type: "image/png", data },
  end: 1,
});
const openai = (data: string) => ({ image_url: { url: `data:image/png;base64,${data}` } });

describe("expandBody", () => {
  const store = new MapStore();
  const id = "0123456789abcdef";
  store.save(id, image(1));
  const ref = `stored:${id}:${IMAGE_SIZE}`;
  const send = async (value: unknown) => {
    const { length, chunks } = expandBody(JSON.stringify(value), store);
    const bytes = Buffer.concat(await gather(chunks));
    expect(bytes.length).toBe(length);
    return JSON.parse(bytes.toString()) as unknown;
  };

  it("puts images into Anthropic and OpenAI bodies, a chunk at a time", async () => {
    expect(await send(anthropic(ref))).toEqual(anthropic(image(1)));
    expect(await send(openai(ref))).toEqual(openai(image(1)));
    const { chunks, ids } = expandBody(JSON.stringify(anthropic(ref)), store);
    expect(ids).toEqual([id]);
    const sizes = (await gather(chunks)).map((chunk) => chunk.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1_000_000);
  });

  it("leaves text that looks like a reference alone", async () => {
    const text = { text: `"type":"base64","media_type":"image/png","data":"${ref}" and ${ref}` };
    expect(await send(text)).toEqual(text);
  });

  it("fails rather than send an image that is missing", async () => {
    const missing = `data:image/png;base64,stored:${"f".repeat(16)}:5`;
    await expect(send({ url: missing })).rejects.toThrow("has 0 of 5 characters");
  });
});

/** The id of stored image `n`. */
const idOf = (n: number) => n.toString(16).padStart(16, "0");

describe("providerWithImages", () => {
  it("leaves text-only turns with the original messages, fetch and payload hooks, even on Astra", async () => {
    const codex = await modelProvider("openai-codex");
    const model = codex?.getModels().find((m) => m.id === "gpt-6.3-astra");
    if (!codex || !model) {
      throw new Error("missing model");
    }
    const streamSimple = vi.fn<typeof codex.streamSimple>();
    const provider = providerWithImages({ ...codex, streamSimple }, new MapStore());
    const context = normalizeContext({
      messages: Array.from({ length: 500 }, (_, i) => ({
        role: "toolResult" as const,
        timestamp: i,
        toolCallId: String(i),
        toolName: "read",
        isError: false,
        content: [{ type: "text" as const, text: "text".repeat(250) }],
      })),
    });
    const options = { fetch: vi.fn<typeof fetch>() };
    provider.streamSimple(model, context, options);
    expect(streamSimple.mock.calls[0]?.[1]).toBe(context);
    expect(streamSimple.mock.calls[0]?.[2]).toBe(options);
  });

  it("tells the store which images each request carries, and that one after a compaction carries none", async () => {
    const codex = await modelProvider("openai-codex");
    const model = codex?.getModels().find((m) => m.id === "gpt-6.3-astra");
    if (!codex || !model) {
      throw new Error("missing model");
    }
    const store = new MapStore();
    const carried = vi.spyOn(store, "carried");
    const provider = providerWithImages({ ...codex, streamSimple: vi.fn() }, store);
    const results = Array.from({ length: 620 }, (_, n) => ({
      role: "toolResult" as const,
      timestamp: n,
      toolCallId: String(n),
      toolName: "read",
      isError: false,
      content: [{ type: "image" as const, mimeType: "image/png", data: `stored:${idOf(n)}:1000` }],
    }));
    const tools = {
      role: "system" as const,
      timestamp: 0,
      content: "",
      toolsAdded: [{ name: "read", description: "Reads.", parameters: {} }],
    };
    provider.streamSimple(model, normalizeContext({ messages: [tools, ...results] }), {});
    const sent = carried.mock.calls[0]?.[0];
    expect(sent).toEqual(Array.from({ length: 319 }, (_, n) => idOf(n + 301)));
    expect(carriedBy(model, results)).toEqual(sent);

    const summary = {
      role: "user" as const,
      timestamp: 1,
      content: "Summary of what came before.",
    };
    provider.streamSimple(model, normalizeContext({ messages: [summary] }), {});
    expect(carried).toHaveBeenCalledTimes(1);
    provider.streamSimple(model, normalizeContext({ messages: [tools, summary] }), {});
    expect(carried.mock.calls[1]?.[0]).toEqual([]);
  });

  const opencode = opencodeGoProvider();
  const apis = [...new Set(opencode.getModels().map((model) => model.api))];

  it.each(apis)("sends stored images in %s requests", async (api) => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor(_length: number) {
          super();
        }
      },
    );
    const store = new MapStore();
    const id = "0123456789abcdef";
    store.save(id, image(1));
    const model = opencode
      .getModels()
      .find((each) => each.api === api && each.input.includes("image"));
    if (model === undefined) {
      return;
    }
    const bodies: Array<string> = [];
    const models = createModels();
    models.setProvider(providerWithImages(opencode, store));
    const call = fauxToolCall("read", { n: 1 }, { id: "call1" });
    await models.completeSimple(
      model,
      {
        messages: [
          { role: "user", content: "Look.", timestamp: 0 },
          fauxAssistantMessage(call, { stopReason: "toolUse" }),
          {
            role: "toolResult",
            toolCallId: "call1",
            toolName: "read",
            content: [{ type: "image", mimeType: "image/png", data: `stored:${id}:${IMAGE_SIZE}` }],
            isError: false,
            timestamp: 0,
          },
        ],
      },
      {
        apiKey: "test",
        maxRetries: 0,
        fetch: async (_input, init) => {
          bodies.push(await new Response(init?.body).text());
          return new Response("{}", { status: 400 });
        },
      },
    );
    vi.unstubAllGlobals();
    expect(bodies[0]).toContain(image(1));
    expect(bodies[0]).not.toContain("stored:");
  });
});

describe("a ChatGPT subscription's requests, which its client compresses", () => {
  it("streams a voice upload and read_audio result as audio on Astra only, even in fast mode", async () => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor() {
          super();
        }
      },
    );
    const codex = await modelProvider("openai-codex");
    const astra = codex?.getModels().find((m) => m.id === "gpt-6.3-astra");
    const other = codex?.getModels().find((m) => m.id === "gpt-6.2-astra");
    if (!codex || !astra || !other) {
      throw new Error("missing models");
    }
    const store = new MapStore();
    const models = createModels({ credentials: chatGptSignIn() });
    models.setProvider(
      providerWithImages(
        providerWithModes(codex, async () => ({
          provider: codex.id,
          modelId: astra.id,
          speed: "fast",
        })),
        store,
      ),
    );
    const wav = Buffer.alloc(32_044);
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24);
    wav.writeUInt32LE(32_000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(32_000, 40);
    expect(audioBlock(wav.subarray(0, 44), "audio/wav")).toMatch(/Invalid/);
    const voice = audioBlock(wav, "audio/wav");
    if (typeof voice === "string") {
      throw new Error(voice);
    }
    const upload = storedBlock(voice, store);
    const clip = storedBlock({ type: "image", mimeType: "audio/mp4", data: "AAAA" }, store);
    const messages: Array<Message> = [
      { role: "user", content: [{ type: "text", text: "Listen." }, upload], timestamp: 0 },
      fauxAssistantMessage(fauxToolCall("read_audio", { path: "clip.m4a" }, { id: "call1" }), {
        stopReason: "toolUse",
      }),
      {
        role: "toolResult",
        toolName: "read_audio",
        toolCallId: "call1",
        timestamp: 0,
        isError: false,
        content: [clip],
      },
    ];
    const sent: Array<string> = [];
    try {
      for (const model of [astra, other]) {
        await models.completeSimple(
          model,
          { messages },
          {
            sessionId: "session",
            maxRetries: 0,
            fetch: async (input, init) => {
              const request = new Request(input, {
                ...uncompressed(init),
                duplex: "half",
              } as RequestInit);
              sent.push(await request.text());
              return new Response("{}", { status: 400 });
            },
          },
        );
      }
    } finally {
      vi.unstubAllGlobals();
    }
    expect(JSON.parse(sent[0] ?? "null")).toMatchObject({
      service_tier: "priority",
      input: expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: [
            { type: "input_text", text: "Listen." },
            { type: "input_audio", audio_url: `data:audio/wav;base64,${voice.data}` },
          ],
        }),
        expect.objectContaining({
          type: "function_call_output",
          output: [{ type: "input_audio", audio_url: "data:audio/mp4;base64,AAAA" }],
        }),
      ]),
    });
    expect(sent[1]).toContain("Audio omitted");
    expect(sent.join("")).not.toMatch(/stored:|input_image/);
  });

  it("carry stored images too", async () => {
    vi.stubGlobal(
      "FixedLengthStream",
      class extends TransformStream {
        constructor(_length: number) {
          super();
        }
      },
    );
    const store = new MapStore();
    const id = "0123456789abcdef";
    store.save(id, image(1));
    const codex = await modelProvider("openai-codex");
    const model = codex?.getModels().find((each) => each.input.includes("image"));
    if (codex === undefined || model === undefined) {
      throw new Error("no ChatGPT model takes images");
    }
    const sent: Array<{ body: string; encoding: string | null }> = [];
    const models = createModels({ credentials: chatGptSignIn() });
    models.setProvider(providerWithImages(codex, store));
    const call = fauxToolCall("read", { n: 1 }, { id: "call1" });
    const context = (data: string) => ({
      messages: [
        { role: "user" as const, content: "Look.", timestamp: 0 },
        fauxAssistantMessage(call, { stopReason: "toolUse" }),
        {
          role: "toolResult" as const,
          toolCallId: "call1",
          toolName: "read",
          content: [{ type: "image" as const, mimeType: "image/png", data }],
          isError: false,
          timestamp: 0,
        },
      ],
    });
    const options = {
      maxRetries: 0,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, { ...init, duplex: "half" } as RequestInit);
        sent.push({
          body: Buffer.from(await request.arrayBuffer()).toString("latin1"),
          encoding: request.headers.get("content-encoding"),
        });
        return new Response("{}", { status: 400 });
      },
    };
    await models.completeSimple(model, context(`stored:${id}:${IMAGE_SIZE}`), options);
    await models.completeSimple(model, { messages: context("").messages.slice(0, 1) }, options);
    vi.unstubAllGlobals();
    expect(sent[0]?.encoding).toBeNull();
    expect(sent[0]?.body).toContain(image(1));
    expect(sent[0]?.body).not.toContain("stored:");
    expect(sent[1]?.encoding).toBe("zstd");
    expect(sent[1]?.body).not.toContain("Look.");
  });
});

describe("an agent that looks at more images than a request or its memory can hold", () => {
  it("keeps them out of its transcript and memory, and can look at an old one again", async () => {
    const requests: Array<{ images: Array<string>; notes: Array<string> }> = [];
    const record = (messages: ReadonlyArray<Message>) =>
      requests.push({ images: imagesIn(messages), notes: notesIn(messages) });
    const storage = new MemoryStorage();
    const { root, store } = await open(storage, [
      ...Array.from({ length: COUNT }, (_, n): FauxResponseFactory => ({ messages }) => {
        record(messages);
        return fauxAssistantMessage(fauxToolCall("read", { n }), { stopReason: "toolUse" });
      }),
      ({ messages }) => {
        record(messages);
        const id = notesIn(messages)[0] ?? "none";
        return fauxAssistantMessage(fauxToolCall("view_image", { id }), { stopReason: "toolUse" });
      },
      ({ messages }) => {
        record(messages);
        return fauxAssistantMessage("done");
      },
    ]);
    const submission = await root.submit(
      { type: "input", content: "Look at them all." },
      BACKGROUND_CONTEXT,
    );
    expect(await submission.wait(BACKGROUND_CONTEXT)).toMatchObject({ status: "done" });

    for (const { images } of requests) {
      expect(images.join("").length).toBeLessThan(IMAGE_SIZE);
      expect(sizeOf(images)).toBeLessThanOrEqual(LIMITS.size);
    }
    const all = requests[COUNT];
    const load = (ref = "") => whole(store, ref.split(":")[1] ?? "");
    expect(await load(all?.images.at(-1))).toBe(image(COUNT - 1));
    expect((all?.images.length ?? 0) + (all?.notes.length ?? 0)).toBe(COUNT);
    expect(await load(requests.at(-1)?.images.at(-1))).toBe(image(0));

    const { items } = await storage.scanEntries(
      { conversationId: root.id },
      1000,
      undefined,
      BACKGROUND_CONTEXT,
    );
    expect(JSON.stringify(items).length).toBeLessThan(IMAGE_SIZE);
  });

  it("recovers a transcript that already holds them all", async () => {
    const storage = new MemoryStorage();
    const before = await open(storage, []);
    await before.root.commit(async (tx) => {
      for (let n = 0; n < COUNT; n++) {
        const id = `call-${n}`;
        const call = fauxAssistantMessage(fauxToolCall("read", { n }, { id }), {
          stopReason: "toolUse",
        });
        await tx.appendEntry(AssistantEntry, before.root.id, { model: [call] });
        await tx.appendEntry(ToolResultEntry, before.root.id, {
          data: { diagnostics: [] },
          model: [
            {
              role: "toolResult",
              toolCallId: id,
              toolName: "read",
              content: [{ type: "image", mimeType: "image/png", data: image(n) }],
              isError: false,
              timestamp: 0,
            },
          ],
        });
      }
    }, BACKGROUND_CONTEXT);

    let sent: ReadonlyArray<Message> = [];
    const { root, store } = await open(storage, [
      ({ messages }) => {
        sent = messages;
        return fauxAssistantMessage("recovered");
      },
    ]);
    const submission = await root.submit(
      { type: "input", content: "Please continue." },
      BACKGROUND_CONTEXT,
    );
    expect(await submission.wait(BACKGROUND_CONTEXT)).toMatchObject({ status: "done" });
    expect(imagesIn(sent).join("").length).toBeLessThan(IMAGE_SIZE);
    expect(sizeOf(imagesIn(sent))).toBeLessThanOrEqual(LIMITS.size);
    expect(imagesIn(sent).length + notesIn(sent).length).toBe(COUNT);
    expect(await Promise.all(notesIn(sent).map((id) => whole(store, id)))).toEqual(
      Array.from({ length: notesIn(sent).length }, (_, n) => image(n)),
    );
    const { entries } = await root.context(BACKGROUND_CONTEXT);
    expect(JSON.stringify(entries).length).toBeLessThan(IMAGE_SIZE);
  });
});

/** The start of a PNG, which is all `read` needs to find its size. */
function pngOf(width: number, height: number): Buffer {
  const header = Buffer.from(
    "89504e470d0a1a0a0000000d494844520000000000000000080200000000000000",
    "hex",
  );
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

async function runReads(
  env: NodeExecutionEnv,
  responses: Array<AssistantMessage | FauxResponseFactory>,
  onRunner?: Parameters<typeof readImagesSafely>[1],
  more?: ReturnType<typeof defineExtension>,
) {
  const faux = fauxProvider({ models: [{ id: "faux", input: ["text", "image"] }] });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(readImagesSafely(createCodingTools(), onRunner));
  if (more !== undefined) {
    registry.install(more);
  }
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry, env: () => env },
    BACKGROUND_CONTEXT,
  );
  const model = faux.getModel();
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  const submission = await root.submit({ type: "input", content: "Look." }, BACKGROUND_CONTEXT);
  expect(await submission.wait(BACKGROUND_CONTEXT)).toMatchObject({ status: "done" });
  const { messages } = await root.context(BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  await rm(env.cwd, { recursive: true });
  return messages;
}

const read = (path: string) => fauxToolCall("read", { path }, { id: path });

const pictureCall = (args: Record<string, string | number | boolean>) =>
  fauxAssistantMessage(fauxToolCall("transcript_images", args), { stopReason: "toolUse" });

it("takes one tool picture out of the chat, its next request, and view_image while keeping the original file", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "images-"));
  const env = new NodeExecutionEnv({ cwd });
  const store = new SqlImageStore(chunkStorage().storage);
  const storage = withStoredImages(new MemoryStorage(), store);
  const registry = createRegistry();
  const beforeRemoval = vi.fn(async () => {});
  const query = transcriptImages({
    async *entries(min) {
      const { items } = await storage.scanEntries(
        { conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
        100,
        undefined,
        BACKGROUND_CONTEXT,
      );
      yield* items.filter((item) => item.id >= min);
    },
    store: () => store,
    beforeRemoval,
    ready: async () => {},
  });
  registry.install(readImagesSafely(createCodingTools()));
  registry.install(imagesExtension(store));
  const { deferred, ...ready } = query;
  expect(deferred).toBe(true);
  registry.install(defineExtension({ name: "pictures", tools: [ready] }));
  const faux = fauxProvider({ models: [{ id: "faux", input: ["text", "image"] }] });
  const models = createModels();
  models.setProvider(providerWithImages(faux.provider, store));
  const harness = await Harness.open(
    storage,
    { models, registry, env: () => env },
    BACKGROUND_CONTEXT,
  );
  const model = faux.getModel();
  const root = await harness.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  const picture = pngOf(123, 234);
  await writeFile(join(cwd, "picture.png"), picture);
  let imageId = "";
  let folder = "";
  let number = 0;
  let next: Array<string> = [];
  faux.setResponses([
    fauxAssistantMessage(read("picture.png"), { stopReason: "toolUse" }),
    ({ messages }) => {
      imageId = imagesIn(messages)[0]?.split(":")[1] ?? "";
      return pictureCall({ save: true });
    },
    ({ messages }) => {
      const text = JSON.stringify(messages.at(-1));
      folder = /copied to (\/tmp\/transcript-images-[\da-f-]+)/.exec(text)?.[1] ?? "";
      number = Number(/(\d+)-0.png/.exec(text)?.[1]);
      return pictureCall({ remove: number, reason: "sensitive field" });
    },
    ({ messages }) => {
      next = imagesIn(messages);
      return fauxAssistantMessage(fauxToolCall("view_image", { id: imageId }), {
        stopReason: "toolUse",
      });
    },
    fauxAssistantMessage("done"),
  ]);
  try {
    const submission = await root.submit({ type: "input", content: "Look." }, BACKGROUND_CONTEXT);
    expect(await submission.wait(BACKGROUND_CONTEXT)).toMatchObject({ status: "done" });
    const { messages } = await root.context(BACKGROUND_CONTEXT);
    expect(JSON.stringify(messages)).toContain("Picture removed by this agent");
    expect(JSON.stringify(messages)).toContain(`No stored image ${imageId}`);
    expect(beforeRemoval).toHaveBeenCalledOnce();
    expect(next).toEqual([]);
    expect(imagesIn(messages)).toEqual([]);
    expect(await readFile(join(folder, `${number}-0.png`))).toEqual(picture);
    expect(await readFile(join(cwd, "picture.png"))).toEqual(picture);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
    await rm(cwd, { recursive: true });
    if (folder) {
      await rm(folder, { recursive: true });
    }
  }
});

describe("readImagesSafely", () => {
  it("waits for the command naming each picture, in either call order, before opening it", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const env = new NodeExecutionEnv({ cwd });
    const fresh = pngOf(640, 480);
    await writeFile(join(cwd, "old [1].png"), pngOf(100, 100));
    await writeFile(join(cwd, "other.png"), pngOf(200, 200));
    const independent = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const order: Array<string> = [];
    const producer = "render 'old [1].png' --output=new.png missing.png";
    const exec = vi.spyOn(env, "exec").mockImplementation(async (command) => {
      if (command === producer) {
        await independent.promise;
        await writeFile(join(cwd, "old [1].png"), fresh);
        await writeFile(join(cwd, "new.png"), fresh);
        order.push("produced");
      } else {
        await opened.promise;
      }
      return { ok: true, value: { exitCode: 0 } };
    });
    const calls = [
      read("old [1].png"),
      fauxToolCall("bash", { command: producer }),
      read("new.png"),
      read("missing.png"),
      fauxToolCall("bash", { command: "inspect new.png.bak" }),
      read("other.png"),
    ];
    const messages = await runReads(
      env,
      [fauxAssistantMessage(calls, { stopReason: "toolUse" }), fauxAssistantMessage("done")],
      async (_, { callId }) => {
        order.push(callId);
        if (callId === "other.png") {
          independent.resolve();
        }
        if (callId === "new.png") {
          opened.resolve();
        }
        return undefined;
      },
    );
    expect(order.slice(0, 2)).toEqual(["other.png", "produced"]);
    expect(exec).toHaveBeenCalledTimes(2);
    const results = messages.filter((message) => message.role === "toolResult");
    for (const id of ["old [1].png", "new.png"]) {
      expect(results.find((result) => result.toolCallId === id)?.content).toContainEqual({
        type: "image",
        data: fresh.toString("base64"),
        mimeType: "image/png",
      });
    }
    expect(results.find((result) => result.toolCallId === "missing.png")?.isError).toBe(true);
  });

  it("retries a missing generated path after its earlier command, outside the serial read queue", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const env = new NodeExecutionEnv({ cwd });
    const path = join(cwd, "generated.png");
    const image = pngOf(160, 120);
    await writeFile(join(cwd, "other.png"), image);
    const missing = Promise.withResolvers<void>();
    const independent = Promise.withResolvers<void>();
    const open = env.openBinaryReader.bind(env);
    const reads = vi.spyOn(env, "openBinaryReader").mockImplementation(async (name, ...rest) => {
      const result = await open(name, ...rest);
      if (name === path && !result.ok) {
        missing.resolve();
      }
      if (name.endsWith("/other.png")) {
        independent.resolve();
      }
      return result;
    });
    vi.spyOn(env, "exec").mockImplementation(async () => {
      await missing.promise;
      await independent.promise;
      await writeFile(path, image);
      return { ok: true, value: { exitCode: 0 } };
    });
    const calls = [
      fauxToolCall("bash", { command: "render $output" }),
      read(path),
      read("other.png"),
    ];
    const messages = await runReads(env, [
      fauxAssistantMessage(calls, { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    expect(imagesIn(messages)).toEqual([image.toString("base64"), image.toString("base64")]);
    expect(reads.mock.calls.map(([name]) => name)).toEqual([path, join(cwd, "other.png"), path]);
  });

  it("retries only the missing region and changed runner read, not a good one or unrelated error", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const env = new NodeExecutionEnv({ cwd });
    const done = Promise.withResolvers<void>();
    let finished = false;
    const exec = env.exec.bind(env);
    vi.spyOn(env, "exec").mockImplementation(async (command, ...rest) => {
      if (typeof command === "string") {
        await done.promise;
        await writeFile(join(cwd, "new.png"), markedPng(50, 50));
        await writeFile(join(cwd, "changed.txt"), "fresh");
        finished = true;
        return { ok: true, value: { exitCode: 0 } };
      }
      const result = await exec(command, ...rest);
      done.resolve();
      return result;
    });
    const seen: Array<string> = [];
    const calls = [
      fauxToolCall("bash", { command: "run" }),
      read("changed.txt"),
      read("existing.txt"),
      read("other.txt"),
      fauxToolCall(
        "read",
        { path: "new.png", region: { x: 0, y: 0, width: 1, height: 1 } },
        { id: "crop" },
      ),
    ];
    const messages = await runReads(
      env,
      [fauxAssistantMessage(calls, { stopReason: "toolUse" }), fauxAssistantMessage("done")],
      async (_, api) => {
        if (api.callId === "crop") {
          return undefined;
        }
        seen.push(api.callId);
        if (api.callId === "existing.txt") {
          return { output: [{ type: "text", text: "unchanged" }] };
        }
        if (api.callId === "other.txt") {
          throw new Error("permission denied");
        }
        if (!finished) {
          throw new Error("changed.txt changed while it was read");
        }
        return { output: [{ type: "text", text: "fresh" }] };
      },
    );
    expect(seen.sort()).toEqual(["changed.txt", "changed.txt", "existing.txt", "other.txt"]);
    expect(messages.filter((m) => m.role === "toolResult" && m.isError)).toHaveLength(1);
    expect(imagesIn(messages)).toHaveLength(1);
  });

  it("sees an earlier read_file_ref replacement, and leaves a later writer out of a missing read", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const env = new NodeExecutionEnv({ cwd });
    const path = join(cwd, "replacement.png");
    const image = pngOf(400, 200);
    await writeFile(path, pngOf(20, 20));
    const save = defineTool({
      name: "read_file_ref",
      description: "Saves a file",
      parameters: obj({ saveTo: str() }),
      execute: async () => {
        await scheduler.wait(30);
        await writeFile(path, image);
        return { output: [] };
      },
    });
    const exists = vi.spyOn(env, "exists");
    const calls = [
      read("missing.txt"),
      fauxToolCall("read_file_ref", { saveTo: "replacement.png" }),
      read(path),
    ];
    const messages = await runReads(
      env,
      [fauxAssistantMessage(calls, { stopReason: "toolUse" }), fauxAssistantMessage("done")],
      undefined,
      defineExtension({ name: "files", tools: [save] }),
    );
    expect(imagesIn(messages)).toEqual([image.toString("base64")]);
    expect(exists).not.toHaveBeenCalled();
  });

  it("shows a file as the calls before it in the same round leave it, not as later ones do", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const env = new NodeExecutionEnv({ cwd });
    const absolutePath = env.absolutePath.bind(env);
    const looked = Promise.withResolvers<void>();
    vi.spyOn(env, "absolutePath").mockImplementation(async (path, ...rest) => {
      // The later one can only begin once the file was looked at, and the earlier one takes its time. Both are held here,
      // before Pi queues writes to one file in the order their paths resolve: the later one, held while first in that
      // queue, would keep the earlier one from ever ending.
      await (path === "note.txt" ? looked.promise : scheduler.wait(100));
      return absolutePath(path, ...rest);
    });
    const show = defineTool({
      name: "show",
      description: "Shows a file",
      parameters: obj({ path: str() }),
      execute: async ({ path }, api, context) => {
        await waitForWriters(path, api, context);
        const text = await readFile(join(cwd, path), "utf8").catch(() => "nothing");
        looked.resolve();
        return { output: [{ type: "text", text }] };
      },
    });
    const messages = await runReads(
      env,
      [
        fauxAssistantMessage(
          [
            fauxToolCall("write", { path: "./note.txt", content: "seen" }),
            fauxToolCall("show", { path: "note.txt" }, { id: "show" }),
            fauxToolCall("write", { path: "note.txt", content: "later" }),
          ],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("done"),
      ],
      undefined,
      defineExtension({ name: "show", tools: [show] }),
    );
    const shown = messages.find((one) => one.role === "toolResult" && one.toolCallId === "show");
    expect(JSON.stringify(shown?.content)).toContain("seen");
  });

  it("shows a scaled preview, maps coordinates and reads a pixel of the original, not the preview", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const path = "a scan 'page' [2].png";
    await writeFile(join(cwd, path), markedPng(2002, 501));
    const calls = [
      read(path),
      fauxToolCall(
        "read",
        { path, region: { x: 2000, y: 500, width: 1, height: 1 } },
        { id: "region" },
      ),
      fauxToolCall(
        "read",
        { path, region: { x: 2000, y: 500, width: 27, height: 2 } },
        { id: "edge" },
      ),
      fauxToolCall(
        "read",
        { path, region: { x: 2002, y: 500, width: 1, height: 1 } },
        { id: "outside" },
      ),
      fauxToolCall(
        "read",
        { path, region: { x: 0, y: 0, width: 2001, height: 1 } },
        { id: "too-wide" },
      ),
    ];
    const messages = await runReads(new NodeExecutionEnv({ cwd }), [
      fauxAssistantMessage(calls, { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    const results = messages.filter((message) => message.role === "toolResult");
    const result = (id: string) => results.find((message) => message.toolCallId === id);
    const bytes = (id: string) =>
      Buffer.from(
        result(id)?.content.find((block) => block.type === "image")?.data ?? "",
        "base64",
      );
    expect(JSON.stringify(result(path))).toMatch(
      /2002x501.*2000x500.*1\.001.*small details.*region/i,
    );
    expect(bytes(path).readUInt32BE(16)).toBe(2000);
    const crop = bytes("region");
    expect(crop.readUInt32BE(16)).toBe(1);
    const start = crop.indexOf("IDAT") + 4;
    expect([...inflateSync(crop.subarray(start))]).toEqual([0, 255, 0, 0]);
    const edge = bytes("edge");
    expect(JSON.stringify(result("edge"))).toMatch(/Clipped.*2x1.*2002x501.*2000,500/);
    expect(edge.readUInt32BE(16)).toBe(2);
    expect(edge.readUInt32BE(20)).toBe(1);
    expect([...inflateSync(edge.subarray(edge.indexOf("IDAT") + 4))]).toEqual([
      0, 255, 0, 0, 0, 0, 0,
    ]);
    expect(result("outside")?.isError).toBe(true);
    expect(JSON.stringify(result("too-wide"))).toMatch(/overlap.*region=/i);
    expect(result("too-wide")?.isError).toBe(true);
  });

  it("cuts a scanned JPEG into JPEGs at the same coordinates, and keeps PNGs lossless", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    const scan = join(cwd, "scan.jpg");
    // A noisy scan, as a camera or scanner gives it.
    execFileSync("python3", [
      "-c",
      `import random
from PIL import Image
random.seed(1)
image = Image.new("RGB", (2400, 1200))
image.putdata([(200 + random.randrange(40), 190 + random.randrange(40), 170 + random.randrange(40)) for _ in range(2400 * 1200)])
image.save(${JSON.stringify(scan)}, "JPEG", quality=90)`,
    ]);
    const region = { x: 100, y: 50, width: 1000, height: 800 };
    const messages = await runReads(new NodeExecutionEnv({ cwd }), [
      fauxAssistantMessage(
        [
          fauxToolCall("read", { path: "scan.jpg", region }, { id: "crop" }),
          fauxToolCall("read", { path: "scan.jpg" }, { id: "preview" }),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("done"),
    ]);
    const results = messages.filter((message) => message.role === "toolResult");
    const result = (id: string) => results.find((message) => message.toolCallId === id);
    const image = (id: string) => result(id)?.content.find((block) => block.type === "image");
    const crop = image("crop");
    expect(crop?.mimeType).toBe("image/jpeg");
    expect(Buffer.from(crop?.data ?? "", "base64").subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
    expect(JSON.stringify(result("crop"))).toContain(
      "Full-resolution 1000x800 region of 2400x1200. Add (100,50) to map coordinates to the original.",
    );
    expect(image("preview")?.mimeType).toBe("image/jpeg");
    expect(JSON.stringify(result("preview"))).toMatch(/Original 2400x1200; preview 2000x1000/);
  });

  it("keeps the crop advice if an oversized image cannot be decoded and leaves small images unchanged", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "images-"));
    await writeFile(join(cwd, "large.png"), pngOf(2064, 1116));
    await writeFile(join(cwd, "small.png"), pngOf(640, 480));
    const seen: Array<string> = [];
    const readThen =
      (path: string): FauxResponseFactory =>
      ({ messages }) => {
        seen.push(JSON.stringify(messages.at(-1)));
        return fauxAssistantMessage(fauxToolCall("read", { path }), { stopReason: "toolUse" });
      };
    await runReads(new NodeExecutionEnv({ cwd }), [
      readThen("large.png"),
      readThen("small.png"),
      ({ messages }) => {
        seen.push(JSON.stringify(messages.at(-1)));
        return fauxAssistantMessage("done");
      },
    ]);
    expect(seen[1]).toMatch(/2064x1116.*Crop it into overlapping parts/);
    expect(seen[2]).toContain('"type":"image"');
    expect(seen[2]).not.toContain("Crop it");
  });
});

describe("withImageData", () => {
  it("puts in the data of each stored image of the entry", async () => {
    const store = new MapStore();
    store.save("00000000000000aa", "AAAA");
    store.save("00000000000000bb", "BBBB");
    const content = ["aa", "bb"].map((end) => ({
      type: "image" as const,
      mimeType: "image/png",
      data: `stored:00000000000000${end}:4`,
    }));
    const entry = { model: [{ role: "user" as const, content, timestamp: 0 }] };
    const found = (await withImageData(entry, store)).model?.[0]?.content;
    const data = found?.map((block) => (block.type === "image" ? block.data : undefined));
    expect(data).toEqual(["AAAA", "BBBB"]);
  });
});

const block = (of: string) => ({ type: "image" as const, mimeType: "image/png", data: of });

it("sends a stored picture in pieces that join to its bytes", async () => {
  const store = new MapStore();
  const data = image(7);
  store.save("00112233445566aa", data);
  const whole = Buffer.from(data, "base64");
  for (const of of [`stored:00112233445566aa:${data.length}`, data]) {
    const sent = await new Response(imageBytes(block(of), store)).arrayBuffer();
    expect(Buffer.from(sent).equals(whole)).toBe(true);
  }
});
