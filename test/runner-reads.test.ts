import { markedPng } from "./region-png";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  Harness,
  hook,
  MemoryStorage,
  ToolTask,
} from "@earendil-works/pi-durable";
import type { ToolExecutionResult } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { ReadToolInput } from "@earendil-works/pi-durable/tools";
import { Connection, localDaemon, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { readImagesSafely } from "../src/images";
import { runnerReads } from "../src/runner-reads";

function png(width: number, bytes: number) {
  const data = Buffer.alloc(bytes, 10);
  data.set(Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(400, 20);
  return data;
}

describe("paired runner reads", () => {
  let cwd: string;
  let connection: Connection;
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "read-"));
    connection = new Connection({ command: [localDaemon()] });
    await writeFile(join(cwd, "test.txt"), "\ufeffline 1\n⚡ one\n⚡ two\nlast");
  });
  afterEach(async () => {
    await connection.close();
    await rm(cwd, { recursive: true, force: true });
  });

  async function run(
    args: Array<ReadToolInput>,
    reader: ReturnType<typeof runnerReads> | undefined,
  ) {
    const results = new Map<string, ToolExecutionResult>();
    const faux = fauxProvider({
      models: [
        {
          id: "text-only",
          input: ["text"],
          inputLimits: { images: { resize: { maxWidth: 700 } } },
        },
      ],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const calls = args.map((a, index) => fauxToolCall("read", a, { id: `r${index}` }));
    faux.setResponses([
      fauxAssistantMessage(calls, { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    const registry = createRegistry();
    registry.install(readImagesSafely(createCodingTools(), reader));
    registry.install(
      defineExtension({
        name: "read-results",
        hooks: [
          hook(ToolTask, {
            afterTool: async (call, result) => {
              results.set(call.id, result);
            },
          }),
        ],
      }),
    );
    const env = new RemoteExecutionEnv({ connection, cwd: process.cwd(), id: "runner:test" });
    const harness = await Harness.open(
      new MemoryStorage(),
      { models, registry, env: () => env },
      context,
    );
    const model = faux.getModel();
    const root = await harness.root(context, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });
    const submission = await root.submit({ type: "input", content: "Read." }, context);
    expect(await submission.wait(context)).toMatchObject({ status: "done" });
    expect(results.size).toBe(calls.length);
    return calls.map(({ id }) => results.get(id));
  }

  it("runs Pi once beside the files and returns the same bytes, values, errors and diagnostics", async () => {
    const image = png(640, 750_000);
    await writeFile(join(cwd, "small.png"), image);
    await writeFile(join(cwd, "large.png"), png(800, 32));
    await writeFile(join(cwd, "empty"), "");
    await writeFile(join(cwd, "capture 10.34\u202fAM.png"), png(80, 32));
    await writeFile(join(cwd, "long"), "\u0000".repeat(60_000));
    const args = [
      { path: join(cwd, "test.txt"), offset: 2, limit: 2 },
      { path: join(cwd, "small.png") },
      { path: join(cwd, "missing") },
      { path: join(cwd, "large.png") },
      { path: join(cwd, "empty") },
      { path: join(cwd, "test.txt"), offset: 100 },
      { path: join(cwd, "long") },
      { path: pathToFileURL(join(cwd, "capture 10.34 AM.png")).href },
      { path: "package.json", limit: 1 },
    ];
    const expected = await run(args, undefined);
    const sent = vi.spyOn(connection, "request");
    const actual = await run(
      args,
      runnerReads(() => connection),
    );
    const [read, ...preparation] = sent.mock.calls.map(([op]) => op);
    expect(read).toBe("process");
    expect(new Set(preparation)).toEqual(new Set(["exec"]));
    expect(actual).toEqual(expected);
    expect(actual[0]?.structuredOutput).toBe("⚡ one\n⚡ two");
    expect(actual[1]?.structuredOutput).toBe(actual[1]?.output?.[0]);
    expect(actual[1]?.structuredOutput).toMatchObject({ data: image.toString("base64") });
    expect(actual[1]?.details).toEqual({ imageUnsupportedByModel: "text-only" });
    expect(actual[2]?.isError).toBe(true);
    expect(actual[3]?.diagnostics?.at(-1)?.code).toBe("crop_image");
    expect(actual[4]?.structuredOutput).toBe("");
    expect(actual[5]?.isError).toBe(true);
    expect(actual[6]?.details).toHaveProperty("truncation");
    expect(actual[7]?.output?.[0]?.type).toBe("image");
  });

  it("fits a runner image to the actual model and returns a requested region at full size", async () => {
    const path = join(cwd, "large study.png");
    await writeFile(path, markedPng(1400, 820));
    const args = [{ path }, { path, region: { x: 700, y: 120, width: 700, height: 700 } }];
    const [preview, region] = await run(
      args,
      runnerReads(() => connection),
    );
    expect(preview?.diagnostics?.[0]?.message).toMatch(/1400x820.*700x410/);
    expect(preview?.details).toEqual({ imageUnsupportedByModel: "text-only" });
    const image = region?.output?.[0];
    expect(image?.type).toBe("image");
    if (image?.type === "image") {
      expect(Buffer.from(image.data, "base64").readUInt32BE(20)).toBe(700);
    }
  });

  it("uses the serial reader on old daemons without process support", async () => {
    const info = await connection.info();
    vi.spyOn(connection, "info").mockResolvedValue({ ...info, features: [] });
    const sent = vi.spyOn(connection, "request");
    const results = await run(
      [
        { path: join(cwd, "test.txt"), limit: 1 },
        { path: join(cwd, "test.txt"), offset: 4 },
      ],
      runnerReads(() => connection),
    );
    expect(results.map((r) => r?.structuredOutput)).toEqual(["line 1", "last"]);
    const ops = sent.mock.calls.map(([op]) => op);
    expect(ops.filter((op) => ["process", "open", "close"].includes(op))).toEqual([
      "open",
      "close",
      "open",
      "close",
    ]);
  });

  it("keeps completed results and falls back only for unread files on a broken stream", async () => {
    const sent = vi
      .spyOn(connection, "request")
      .mockImplementationOnce(async (_op, _params, options) => {
        const first = JSON.stringify({ text: "already read", diagnostics: [] });
        const second = JSON.stringify({
          size: 1_000_000_000,
          mimeType: "image/png",
          diagnostics: [],
        });
        const output = { kind: "output", stream: "stdout" };
        options?.onEvent?.(output, Buffer.from(first.slice(0, 10)));
        options?.onEvent?.(output, Buffer.from(first.slice(10) + "\n" + second + "\n"));
        throw new Error("connection lost");
      });
    const read = runnerReads(() => connection);
    const [a, b] = await run(
      [{ path: join(cwd, "removed") }, { path: join(cwd, "test.txt"), limit: 1 }],
      read,
    );
    expect(a?.structuredOutput).toBe("already read");
    expect(b?.structuredOutput).toBe("line 1");
    expect(sent.mock.calls.filter(([op]) => op === "open")).toHaveLength(1);
    await connection.close();
    connection = new Connection({ command: [localDaemon()] });
    const again = vi.spyOn(connection, "request");
    expect(
      (await run([{ path: join(cwd, "test.txt"), offset: 4 }], read))[0]?.structuredOutput,
    ).toBe("last");
    expect(again.mock.calls.map(([op]) => op)).toEqual(["process"]);
  });

  it("stops an interrupted helper without losing its other calls", async () => {
    const cancel = new AbortController();
    const real = connection.request.bind(connection);
    let stopped = false;
    vi.spyOn(connection, "request").mockImplementationOnce((op, params, options) =>
      real(op, params, {
        ...options,
        onEvent: (event, data) => {
          if (event.kind === "started") {
            cancel.abort();
            stopped = options?.signal?.aborted === true;
          }
          options?.onEvent?.(event, data);
        },
      }),
    );
    const read = runnerReads(() => connection);
    const [cancelled, live] = await run(
      [{ path: join(cwd, "test.txt") }, { path: join(cwd, "test.txt"), offset: 4 }],
      (args, api, ctx) =>
        read(args, api, api.callId === "r0" ? withAbortSignal(cancel.signal, ctx) : ctx),
    );
    expect(stopped).toBe(true);
    expect(cancelled?.isError).toBe(true);
    expect(live?.structuredOutput).toBe("last");
  });
});
