import { createAssistantMessageEventStream, normalizeContext } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vite-plus/test";
import { callsForLook, MissLedger, sumOfMisses } from "../src/cache-misses.ts";
import type { MissCause } from "../src/cache-misses.ts";
import { leftOutIn } from "../src/images.ts";
import { CacheMisses } from "../src/miss-counter.ts";
import { missTask, missText } from "../src/miss-task.ts";
import { usageWithoutAgents } from "../web/usage-model.ts";
import { nodeSql } from "./node-sql.ts";

const MINUTE = 60_000;
const START = Date.parse("2027-01-01T12:00:00Z");

type Asked = {
  after?: number;
  prompt: number;
  cached: number;
  provider?: string;
  thinking?: "high";
  start?: number;
  instructions?: string;
  tool?: string;
  leftOut?: number;
  session?: string;
};

const SAW = '[You saw image "a" here. It was taken out.]';

/** What is counted once these requests of one chat are answered, each `after` the one before. */
async function counted(requests: ReadonlyArray<Asked>) {
  const kv = new Map<string, unknown>();
  const store = {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- stands in for SyncKvStorage.
    get: <T>(key: string) => kv.get(key) as T | undefined,
    put: (key: string, value: unknown) => void kv.set(key, value),
  };
  const misses = new CacheMisses(store);
  vi.useFakeTimers({ now: START });
  try {
    for (const one of requests) {
      const { after = 1, prompt, cached, provider = "anthropic", start = 1, leftOut = 0 } = one;
      vi.setSystemTime(Date.now() + after * MINUTE);
      const faux = fauxProvider({ provider, models: [{ id: "m" }] });
      const message: AssistantMessage = {
        ...fauxAssistantMessage("ok"),
        usage: {
          input: 0,
          output: 1,
          cacheRead: cached,
          cacheWrite: prompt - cached,
          totalTokens: prompt + 1,
          cost: {
            input: 0,
            output: 0,
            cacheRead: (cached * 0.2) / 1e6,
            cacheWrite: ((prompt - cached) * 8) / 1e6,
            total: 0,
          },
        },
      };
      const wrapped = misses.wrap({
        ...faux.provider,
        streamSimple: () => {
          const stream = createAssistantMessageEventStream();
          stream.push({ type: "done", reason: "stop", message });
          return stream;
        },
      });
      const messages: Array<Message> = [
        { role: "user", content: "First", timestamp: start },
        ...Array.from({ length: leftOut }, () => ({
          role: "user" as const,
          content: [{ type: "text" as const, text: SAW }],
          timestamp: 2,
        })),
      ];
      const context = normalizeContext({
        systemPrompt: one.instructions ?? "Be brief",
        messages,
        tools: [{ name: one.tool ?? "bash", description: "", parameters: { type: "object" } }],
      });
      await wrapped
        .streamSimple(faux.getModel(), context, {
          sessionId: one.session ?? "s",
          ...(one.thinking !== undefined && { reasoning: one.thinking }),
        })
        .result();
      await vi.advanceTimersByTimeAsync(0);
    }
    return misses.total;
  } finally {
    vi.useRealTimers();
  }
}

const first: Asked = { prompt: 100_000, cached: 0 };
const missed: Asked = { prompt: 101_000, cached: 10_000 };

it.each<[MissCause, Array<Asked>]>([
  ["other", [first, missed]],
  ["expired", [first, { ...missed, after: 61 }]],
  ["other", [first, { ...missed, after: 59 }]],
  ["compaction", [first, { ...missed, start: 9, after: 61 }]],
  ["pictures", [first, { ...missed, leftOut: 3 }]],
  ["instructions", [first, { ...missed, instructions: "Be long" }]],
  ["tools", [first, { ...missed, tool: "read" }]],
  ["model", [first, { ...missed, thinking: "high" }]],
])("counts what is read again as %s", async (cause, requests) => {
  const { "anthropic/m": misses } = (await counted(requests)) ?? {};
  expect(misses).toEqual({
    [cause]: { times: 1, tokens: 90_000, cost: expect.closeTo((90_000 * 7.8) / 1e6) },
  });
});

it("expects OpenAI to keep a chat for half an hour", async () => {
  const openai = { provider: "openai-codex" };
  const after = async (minutes: number) =>
    Object.keys(
      (
        await counted([
          { ...first, ...openai },
          { ...missed, ...openai, after: minutes },
        ])
      )?.["openai-codex/m"] ?? {},
    );
  expect(await after(29)).toEqual(["other"]);
  expect(await after(31)).toEqual(["expired"]);
});

it("counts nothing for a first request, new messages, the cache's own steps or another conversation", async () => {
  expect(await counted([first])).toBeUndefined();
  expect(await counted([first, { prompt: 200_000, cached: 99_000 }])).toBeUndefined();
  expect(await counted([first, { prompt: 100_000, cached: 96_000 }])).toBeUndefined();
  expect(await counted([first, { ...missed, session: "other" }])).toBeUndefined();
});

it("compares each request with the one before it, and adds up by cause", async () => {
  const total = await counted([
    first,
    { prompt: 110_000, cached: 100_000 },
    { prompt: 120_000, cached: 10_000, after: 90 },
    { prompt: 130_000, cached: 120_000, after: 50 },
    { prompt: 130_000, cached: 0, after: 90 },
  ]);
  expect(total?.["anthropic/m"]).toMatchObject({ expired: { times: 2, tokens: 230_000 } });
});

const user = (text: string): Message => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 1,
});

it("recognises the notes that stand for pictures left out", () => {
  expect(leftOutIn([user(SAW), user("I saw [You saw image x"), user("Hello")])).toBe(1);
});

const DAY = "2027-01-01";
const row = { times: 1, tokens: 1000, cost: 1 };

it("books only what a report adds, for the agent's owner", () => {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT, model TEXT)");
  sql.exec("INSERT INTO agents (id, owner) VALUES ('a', 'ada'), ('b', 'eve')");
  const ledger = new MissLedger(sql);
  const twice = { times: 2, tokens: 3000, cost: 4 };
  expect(ledger.record("a", { "x/m": { expired: row } }, DAY)).toBe(true);
  expect(ledger.record("a", { "x/m": { expired: row } }, "2027-01-02")).toBe(false);
  expect(ledger.record("b", { "x/m": { other: row } }, DAY)).toBe(true);
  const reopened = new MissLedger(sql);
  expect(reopened.record("a", { "x/m": { expired: twice, tools: row } }, "2027-01-02")).toBe(true);
  const own = { agentId: "a", model: "x/m" };
  expect(reopened.rows("ada", DAY, "2027-01-02")).toEqual([
    { ...own, ...row, day: DAY, cause: "expired" },
    { ...own, day: "2027-01-02", cause: "expired", times: 1, tokens: 2000, cost: 3 },
    { ...own, ...row, day: "2027-01-02", cause: "tools" },
  ]);
  expect(reopened.rows("ada", "2027-01-02", "2027-01-02")).toHaveLength(2);
});

it("calls for a look once a day passes the amount, and again only after a week or for twice as much", () => {
  const alerts = { then: "report", day: 300 } as const;
  const told = { day: DAY, cost: 310 };
  expect(callsForLook(299, DAY, alerts, undefined)).toBe(false);
  expect(callsForLook(300, DAY, alerts, undefined)).toBe(true);
  expect(callsForLook(300, DAY, { ...alerts, then: "nothing" }, undefined)).toBe(false);
  expect(callsForLook(5000, DAY, alerts, told)).toBe(false);
  expect(callsForLook(400, "2027-01-02", alerts, told)).toBe(false);
  expect(callsForLook(620, "2027-01-02", alerts, told)).toBe(true);
  expect(callsForLook(400, "2027-01-08", alerts, told)).toBe(true);
  expect(callsForLook(0, DAY, { ...alerts, day: 0 }, undefined)).toBe(false);
});

it("gives the agent that looks the causes and agents, and what its owner allows it", () => {
  const rows = [
    { ...row, cost: 250, day: DAY, agentId: "a", model: "x/m", cause: "pictures" as const },
    { ...row, cost: 60, day: DAY, agentId: "b", model: "x/m", cause: "expired" as const },
  ];
  const text = missText("x", DAY, rows);
  expect(text).toContain("$310.00 at API prices on 2027-01-01 so far: 2K tokens");
  const of = { provider: "x", text, rows, names: new Map([["a", "Maps (agent a)"]]), page: "p" };
  const task = missTask({ ...of, mayFix: false });
  expect(task).toContain("- older pictures were left out to fit the request: $250.00, 1 time");
  expect(task).toContain("- Maps (agent a): $250.00\n- b: $60.00");
  expect(task).toContain("report only");
  expect(missTask({ ...of, mayFix: true })).toContain("automatic cost-fix mode");
});

it("keeps the misses without the agents behind them", () => {
  const of = { day: DAY, model: "x/m", cause: "expired" as const };
  const rows = [
    { ...row, ...of, agentId: "a" },
    { ...row, ...of, agentId: "b" },
  ];
  const misses = { since: 0, rows, alerts: { then: "report" as const, day: 300 } };
  const kept = usageWithoutAgents({
    since: 0,
    days: [DAY],
    rows: [],
    byKey: [],
    projects: [],
    misses,
  });
  expect(kept.misses?.rows).toEqual([{ ...of, agentId: "", ...sumOfMisses(rows) }]);
});
