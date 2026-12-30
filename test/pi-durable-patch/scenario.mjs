// One session's life on Node's SQLite, for comparing pi-durable's stored rows with and without the patch in
// patches/pi-durable-narrow-upsert.ts: `node scenario.mjs <file> first` runs a plain tool call, a background task, a
// parked tool that a signal wakes, an aborted parked tool, then dies in the middle of a tool call; `then` reopens the file,
// resumes that call and finishes the background task; `dump` prints every row. The clock and ids are made up, so the
// same code stores the same rows.
import { DatabaseSync } from "node:sqlite";
import process from "node:process";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineSignal,
  defineTask,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

const [file = "", step = ""] = process.argv.slice(2);

if (step === "dump") {
  const db = new DatabaseSync(file, { readOnly: true });
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map(({ name }) => String(name));
  const dump = Object.fromEntries(
    tables.map((name) => [name, db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()]),
  );
  process.stdout.write(JSON.stringify(dump));
  process.exit(0);
}

// Still between the steps: how often a wait looks at it depends on how fast the machine is.
const start = Date.UTC(2026, 11, 30);
let clock = start;
const now = () => clock;
const tick = () => {
  clock += 1000;
};
Date.now = now;
// pi-ai measures assistant stream durations with the monotonic clock.
performance.now = () => clock - start;
let ids = 0;
crypto.randomUUID = () => {
  ids += 1;
  return `00000000-0000-7000-8000-${String(ids).padStart(12, "0")}`;
};
const getRandomValues = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = (array) => {
  getRandomValues(array);
  array.fill(7);
  return array;
};
let seed = 1;
Math.random = () => {
  seed = (seed * 16_807) % 2_147_483_647;
  return seed / 2_147_483_647;
};

const Ping = defineSignal({ name: "test.ping", version: 1, schema: obj({ text: str() }) });
const parked = new Map();
const Ticker = defineTask({
  name: "test.ticker",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (_task, runtime, ctx) =>
      runtime.commit(
        () => ({ status: "sleeping", signals: [Ping.key("tick")], checkpoint: { phase: "done" } }),
        ctx,
      ),
    done: (_task, runtime, ctx) =>
      runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result: "ticked" } }),
        ctx,
      ),
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
const text = (value) => ({ output: [{ type: "text", text: value }] });
const tools = defineExtension({
  name: "scenario",
  tasks: [Ticker],
  tools: [
    defineTool({
      name: "echo",
      description: "Says it back",
      parameters: obj({ text: str() }),
      execute: async ({ text: said }) => text(said),
    }),
    defineTool({
      name: "await_ping",
      description: "Waits for a ping",
      parameters: obj({ key: str() }),
      replay: "safe",
      async execute({ key }, api, ctx) {
        const state = await api.readSignal(Ping, key, ctx);
        if (state?.kind === "value") {
          return text(`pinged ${state.value.text}`);
        }
        parked.set(key, api.taskId);
        return { kind: "sleep", signals: [Ping.key(key)], checkpoint: { key } };
      },
      async cancel() {},
    }),
    defineTool({
      name: "crashy",
      description: "Dies the first time",
      parameters: obj({}),
      replay: "safe",
      async execute() {
        if (step === "first") {
          process.exit(0);
        }
        return text("survived");
      },
    }),
  ],
});

const faux = fauxProvider({ models: [{ id: "scripted" }] });
const models = createModels();
models.setProvider(faux.provider);
const registry = createRegistry();
registry.install(tools);
const storage = await openNodeSqliteStorage(file);
const harness = await Harness.open(storage, { models, registry, now }, context);
const model = faux.getModel();
const root = await harness.root(context, {
  agent: { model: { provider: model.provider, modelId: model.id } },
});
const call = (name, args, id) =>
  fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" });
const settle = async (content) => {
  tick();
  return (await root.submit({ type: "input", content }, context)).wait(context);
};
const until = async (check) => {
  while (!check()) {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
};

if (step === "first") {
  faux.setResponses([call("echo", { text: "hi" }, "c1"), fauxAssistantMessage("echoed")]);
  await settle("Echo hi.");

  await root.commit(
    (tx) => tx.createTask(Ticker, {}, { ownership: { kind: "conversation" }, background: true }),
    context,
  );

  faux.setResponses([call("await_ping", { key: "one" }, "c2"), fauxAssistantMessage("pinged")]);
  const waiting = settle("Wait for a ping.");
  await until(() => parked.has("one"));
  await until(() => harness.wake().active === false);
  tick();
  await harness.signal(parked.get("one"), Ping, "one", { text: "hello" }, context);
  await waiting;

  faux.setResponses([
    call("await_ping", { key: "never" }, "c3"),
    fauxAssistantMessage("unreachable"),
  ]);
  tick();
  void root.submit({ type: "input", content: "Wait forever." }, context);
  await until(() => parked.has("never"));
  await until(() => harness.wake().active === false);
  tick();
  await root.abort(context);

  faux.setResponses([call("crashy", {}, "c4"), fauxAssistantMessage("after the crash")]);
  await settle("Crash.");
} else if (step === "then") {
  clock += 60_000;
  faux.setResponses([fauxAssistantMessage("after the crash")]);
  harness.resume();
  await root.waitForIdle(context);
  tick();
  await harness.signal(findTicker(), Ping, "tick", { text: "tock" }, context);
  await until(() => harness.wake().active === false);
  await harness.close(context);
}

function findTicker() {
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT id FROM tasks WHERE kind = 'test.ticker'").get();
  return Number(row?.id);
}
