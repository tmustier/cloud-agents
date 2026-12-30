import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { Usage } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
  recordUsage,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import {
  bookJudgeSpent,
  countHistory,
  historyCounts,
  usageByModel,
  UsageLedger,
} from "../src/usage.ts";
import type { AgentUsage, ModelUsage } from "../src/usage.ts";
import { nodeSql } from "./node-sql.ts";

const OPUS = "anthropic/claude-opus-5-5";
const HAIKU = "anthropic/claude-haiku-5";
const START = Date.parse("2026-07-01T12:00:00Z");
const HOUR = 3_600_000;

/** A ledger beside the agents of `ada`, who has all but `theirs`; `queries` counts what it is asked. */
function ledgerSince(since: number, timeZone: string) {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
  sql.exec(
    "INSERT INTO agents VALUES ('a', 'ada'), ('old', 'ada'), ('quiet', 'ada'), ('theirs', 'eve')",
  );
  const queries: Array<string> = [];
  const ledger = new UsageLedger(
    {
      exec: (query, ...bindings) => {
        queries.push(query);
        return sql.exec(query, ...bindings);
      },
    },
    since,
    timeZone,
  );
  return { ledger, queries };
}

const used = (n: number): ModelUsage => ({
  input: n,
  output: 2 * n,
  cacheRead: 10 * n,
  cacheWrite: 3 * n,
  cost: n / 100,
});

it("books only what a report adds, on the owner's day", () => {
  const { ledger } = ledgerSince(START, "Europe/London");
  const agent = { id: "a", createdAt: START + 1 };
  ledger.record(agent, { [OPUS]: used(1) }, START + HOUR);
  ledger.record(agent, { [OPUS]: used(1) }, START + 2 * HOUR);
  ledger.record(agent, { [OPUS]: used(4), [HAIKU]: used(1) }, START + 11.5 * HOUR);
  const report = ledger.report("ada", 3, START + 11.5 * HOUR);
  expect(report.days).toEqual(["2026-06-30", "2026-07-01", "2026-07-02"]);
  expect(report.rows).toHaveLength(3);
  expect(report.rows).toEqual(
    expect.arrayContaining([
      { day: "2026-07-01", agentId: "a", model: OPUS, ...used(1) },
      { day: "2026-07-02", agentId: "a", model: OPUS, ...used(3) },
      { day: "2026-07-02", agentId: "a", model: HAIKU, ...used(1) },
    ]),
  );
  expect(ledger.report("ada", 1, START + 11.5 * HOUR).rows).toHaveLength(2);
});

it("leaves out what an agent used before recording began", () => {
  const { ledger } = ledgerSince(START, "UTC");
  const agent = { id: "old", createdAt: START - 1 };
  ledger.record(agent, { [OPUS]: used(100) }, START);
  ledger.record(agent, { [OPUS]: used(101) }, START + HOUR);
  expect(ledger.report("ada", 7, START).rows).toMatchObject([
    { input: 1, output: 2, cacheRead: 10 },
  ]);

  const quiet = { id: "quiet", createdAt: START - 1 };
  ledger.record(quiet, {}, START);
  ledger.record(quiet, { [OPUS]: used(5) }, START + HOUR);
  expect(ledger.report("ada", 7, START).rows).toHaveLength(2);
});

it("takes an agent's first report with figures as its start, after reports of the release before", () => {
  const { ledger } = ledgerSince(START, "UTC");
  const agent = { id: "old", createdAt: START - 1 };
  ledger.record(agent, undefined, START);
  ledger.record(agent, { [OPUS]: used(100) }, START + HOUR);
  expect(ledger.report("ada", 1, START + HOUR).rows).toEqual([]);
  ledger.record(agent, { [OPUS]: used(103) }, START + 2 * HOUR);
  expect(ledger.report("ada", 1, START + HOUR).rows).toMatchObject([{ input: 3, output: 6 }]);
});

it("shows an owner only their own agents, though one database may hold two owners'", () => {
  const { ledger } = ledgerSince(START, "UTC");
  ledger.record({ id: "a", createdAt: START }, { [OPUS]: used(1) }, START);
  ledger.record({ id: "theirs", createdAt: START }, { [OPUS]: used(9) }, START);
  expect(ledger.report("ada", 1, START).rows.map(({ agentId }) => agentId)).toEqual(["a"]);
  expect(ledger.report("eve", 1, START).rows.map(({ agentId }) => agentId)).toEqual(["theirs"]);
});

it("reads one row per model and writes nothing for a report that adds nothing, however long the past", () => {
  const { ledger, queries } = ledgerSince(START, "UTC");
  const agent = { id: "a", createdAt: START };
  for (let day = 1; day <= 365; day++) {
    ledger.record(agent, { [OPUS]: used(day) }, START + day * 24 * HOUR);
  }
  expect(ledger.report("ada", 365, START + 365 * 24 * HOUR).rows).toHaveLength(365);
  queries.length = 0;
  ledger.record(agent, { [OPUS]: used(365) }, START + 366 * 24 * HOUR);
  expect(queries).toEqual(["SELECT * FROM usage_totals WHERE agent_id = ?"]);
});

it("counts requests and what tools answered", () => {
  const requests = new Map<string, number>();
  const tools = new Map<string, AgentUsage["tools"][number]>();
  const spent = { ...used(1), totalTokens: 16 };
  const answer = {
    role: "assistant" as const,
    content: [],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-opus-5-5",
    usage: { ...spent, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop" as const,
    timestamp: START,
  };
  const result = (text: string) => ({
    role: "toolResult" as const,
    toolCallId: text,
    toolName: "bash",
    content: [{ type: "text" as const, text }],
    isError: false,
    timestamp: START,
  });
  countHistory([{ model: [answer] }, { model: [result("four")] }, {}], requests, tools);
  countHistory([{ model: [answer] }, { model: [result("sixsix")] }], requests, tools);
  expect([...requests]).toEqual([[OPUS, 2]]);
  expect([...tools.values()]).toEqual([{ name: "bash", calls: 2, characters: 10 }]);
});

it("keeps what the live release spent on judging in an agent's totals, and off every day", async () => {
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  await harness.root(BACKGROUND_CONTEXT, {
    agent: { model: { provider: "anthropic", modelId: "claude-opus-5-5" } },
  });
  const small = { provider: "anthropic", id: "claude-haiku-5" };
  const book = async ({ provider, id }: typeof small, usage: Usage) => {
    await harness.commit(
      (tx) => recordUsage(tx, ROOT_CONVERSATION_ID, "models", `${provider}/${id}`, usage),
      BACKGROUND_CONTEXT,
    );
  };
  const totals = async () => usageByModel((await harness.usage(BACKGROUND_CONTEXT)).models);
  const stored = new Map<string, unknown>([["judgeSpent", { input: 40, output: 500, cost: 0.25 }]]);
  const kv = {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
    get: <T>(key: string) => stored.get(key) as T | undefined,
    delete: (key: string) => stored.delete(key),
  };
  const { ledger } = ledgerSince(START, "UTC");
  const agent = { id: "old", createdAt: START - 1 };

  await expect(
    bookJudgeSpent(kv, small, () => Promise.reject(new Error("full"))),
  ).rejects.toThrow();
  await bookJudgeSpent(kv, small, book);
  await bookJudgeSpent(kv, small, book);
  expect(await totals()).toMatchObject({ [HAIKU]: { input: 40, output: 500, cost: 0.25 } });
  ledger.record(agent, await totals(), START);
  expect(ledger.report("ada", 1, START).rows).toEqual([]);

  await book(small, {
    input: 1,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 11,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
  });
  expect(await totals()).toMatchObject({ [HAIKU]: { input: 41, output: 510, cost: 0.75 } });
  ledger.record(agent, await totals(), START);
  expect(ledger.report("ada", 1, START).rows).toMatchObject([{ input: 1, output: 10, cost: 0.5 }]);
});

it("counts only new tool results on the next visit, including after a restart or an interrupted read", async () => {
  const kept = new Map<string, unknown>();
  let writes = 0;
  const kv = {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
    get: <T>(key: string) => structuredClone(kept.get(key)) as T | undefined,
    put: (key: string, value: unknown) => {
      writes++;
      kept.set(key, structuredClone(value));
    },
  };
  const read: Array<number> = [];
  const count = (through: number, fail = false) =>
    historyCounts(kv, async function* (after) {
      for (let id = after + 1; id <= through; id++) {
        read.push(id);
        yield [
          {
            id,
            model: [
              {
                role: "toolResult",
                toolName: "read",
                toolCallId: String(id),
                timestamp: id,
                isError: false,
                content: [{ type: "text", text: "abc" }],
              },
            ],
          },
        ];
        if (fail) {
          throw new Error("Interrupted");
        }
      }
    });
  expect((await count(999)).tools.get("read")).toMatchObject({ calls: 1000, characters: 3000 });
  read.length = 0;
  await count(999);
  expect(read).toEqual([]);
  expect(writes).toBe(1);
  await expect(count(1001, true)).rejects.toThrow("Interrupted");
  expect((await count(1001)).tools.get("read")).toMatchObject({ calls: 1002, characters: 3006 });
  expect(read).toEqual([1000, 1000, 1001]);
  expect(writes).toBe(2);
});
