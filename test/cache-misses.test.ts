import { createAssistantMessageEventStream, normalizeContext } from "@earendil-works/pi-ai";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vite-plus/test";
import { lookFor, MissLedger, sentIn, sumOfMisses } from "../src/cache-misses.ts";
import type { MissCause } from "../src/cache-misses.ts";
import { leftOutIn } from "../src/images.ts";
import { CacheMisses, RENEWAL } from "../src/miss-counter.ts";
import { hitTask, hitText } from "../src/miss-task.ts";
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
  isRenewal?: boolean;
  /** The requests that made the message, as the Antigravity CLI's provider lists them. */
  requests?: Array<{ prompt: number; cached: number; cause?: string }>;
};

const costOf = (prompt: number, cached: number) => ({
  input: 0,
  output: 0,
  cacheRead: (cached * 0.2) / 1e6,
  cacheWrite: ((prompt - cached) * 8) / 1e6,
  total: (cached * 0.2 + (prompt - cached) * 8) / 1e6,
});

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
      const cost = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
      const faux = fauxProvider({ provider, models: [{ id: "m", cost }] });
      const message: AssistantMessage = {
        ...fauxAssistantMessage("ok"),
        usage: {
          input: 0,
          output: 1,
          cacheRead: cached,
          cacheWrite: prompt - cached,
          totalTokens: prompt + 1,
          cost: costOf(prompt, cached),
        },
        ...(one.requests !== undefined && {
          diagnostics: [
            {
              type: "requests",
              timestamp: Date.now(),
              details: {
                requests: one.requests.map((request) => ({
                  input: 0,
                  output: 1,
                  cacheRead: request.cached,
                  cacheWrite: request.prompt - request.cached,
                  cost: costOf(request.prompt, request.cached),
                  ...(request.cause !== undefined && { cause: request.cause }),
                })),
              },
            },
          ],
        }),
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
        ...(one.isRenewal === true
          ? [{ role: "user" as const, content: RENEWAL, timestamp: Date.now() }]
          : []),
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

it("compares each request the Antigravity CLI lists with the one before, and takes the cause it gives", async () => {
  const agy = { provider: "antigravity" };
  const misses = await counted([
    { ...first, ...agy, requests: [{ prompt: 100_000, cached: 0 }] },
    { prompt: 0, cached: 0, ...agy, requests: [] },
    {
      prompt: 201_000,
      cached: 100_000,
      ...agy,
      requests: [
        { prompt: 100_500, cached: 100_000 },
        { prompt: 100_500, cached: 500, cause: "restarted" },
      ],
    },
    { ...missed, ...agy, after: 31, requests: [{ prompt: 101_000, cached: 10_000 }] },
  ]);
  expect(misses?.["antigravity/m"]).toEqual({
    restarted: { times: 1, tokens: 100_000, cost: expect.closeTo((100_000 * 7.8) / 1e6) },
    expired: { times: 1, tokens: 90_500, cost: expect.closeTo((90_500 * 7.8) / 1e6) },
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

it("counts what renewing the cache costs, and what it saved once the agent goes on", async () => {
  const renewal: Asked = { prompt: 100_010, cached: 100_000, after: 55, isRenewal: true };
  const onward: Asked = { prompt: 101_000, cached: 100_000, after: 50 };
  const renewed = {
    times: 2,
    tokens: 200_020,
    cost: expect.closeTo((200_000 * 0.2 + 20 * 8) / 1e6),
  };
  expect((await counted([first, renewal, renewal]))?.["anthropic/m"]).toEqual({ renewed });
  expect((await counted([first, renewal, renewal, onward, onward]))?.["anthropic/m"]).toEqual({
    renewed,
    saved: { times: 1, tokens: 100_000, cost: expect.closeTo((100_000 * 7.8) / 1e6) },
  });
});

it("counts nothing as saved when the agent goes on within the hour all the same", async () => {
  const renewal: Asked = { prompt: 100_010, cached: 100_000, after: 55, isRenewal: true };
  const total = await counted([first, renewal, { prompt: 101_000, cached: 100_000, after: 4 }]);
  expect(Object.keys(total?.["anthropic/m"] ?? {})).toEqual(["renewed"]);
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
  expect(reopened.between("ada", DAY, "2027-01-02").missed).toEqual([
    { ...own, ...row, day: DAY, cause: "expired" },
    { ...own, day: "2027-01-02", cause: "expired", times: 1, tokens: 2000, cost: 3 },
    { ...own, ...row, day: "2027-01-02", cause: "tools" },
  ]);
  expect(reopened.between("ada", "2027-01-02", "2027-01-02").missed).toHaveLength(2);
  reopened.record("a", { "x/m": { renewed: row } }, DAY);
  expect(reopened.between("ada", DAY, DAY).warmth).toEqual([
    { ...own, ...row, day: DAY, kind: "renewed" },
  ]);
});

const at = (percent: number, millions = 200) => ({
  tokens: millions * 1e6,
  cached: millions * 1e4 * percent,
});

it("calls for one look while a provider's hit rate is low, and for another once it was up again", () => {
  const alerts = { then: "report", below: 94, least: 100 } as const;
  const NEXT = "2027-01-02";
  expect(lookFor(at(94), DAY, alerts, undefined)).toBeUndefined();
  expect(lookFor(at(93.9), DAY, alerts, undefined)).toBe("look");
  expect(lookFor(at(50, 99), DAY, alerts, undefined)).toBeUndefined();
  expect(lookFor(at(50), DAY, { ...alerts, then: "nothing" }, undefined)).toBeUndefined();
  expect(lookFor(at(0, 0), DAY, { ...alerts, least: 0 }, undefined)).toBeUndefined();
  expect(lookFor(at(99), DAY, alerts, DAY)).toBeUndefined();
  expect(lookFor(at(80), NEXT, alerts, DAY)).toBeUndefined();
  expect(lookFor(at(50, 99), NEXT, alerts, DAY)).toBeUndefined();
  expect(lookFor(at(96), NEXT, alerts, DAY)).toBe("recovered");
});

it("counts what a provider was sent, without what it wrote", () => {
  const used = { input: 1, output: 50, cacheRead: 90, cacheWrite: 9 };
  expect(sentIn([used, used])).toEqual({ tokens: 200, cached: 180 });
  expect(sentIn([used, used], 80)).toEqual({ tokens: 120, cached: 100 });
});

it("gives the agent that looks the rate, causes and agents, and what its owner allows it", () => {
  const rows = [
    { ...row, tokens: 2e6, day: DAY, agentId: "a", model: "x/m", cause: "pictures" as const },
    { ...row, tokens: 5e5, day: DAY, agentId: "b", model: "x/m", cause: "expired" as const },
  ];
  const text = hitText("x", DAY, { tokens: 1e8, cached: 9.07e7 }, 94);
  expect(text).toBe(
    "Cache hits at x are at 90.7% on 2027-01-01 so far, below the 94% you set: of 100M tokens sent, 9.3M did not come from its cache.",
  );
  const of = { text, rows, names: new Map([["a", "Maps (agent a)"]]), page: "p" };
  const task = hitTask({ ...of, mayFix: false });
  expect(task).toContain("- older pictures were left out to fit the request: 2M, 1 time");
  expect(task).toContain("- Maps (agent a): 2M\n- b: 500K");
  expect(task).toContain("report only");
  expect(hitTask({ ...of, mayFix: true })).toContain("automatic cost-fix mode");
  expect(hitTask({ ...of, rows: [], mayFix: true })).toContain("No cache misses are recorded");
});

it("keeps the misses without the agents behind them", () => {
  const of = { day: DAY, model: "x/m", cause: "expired" as const };
  const rows = [
    { ...row, ...of, agentId: "a" },
    { ...row, ...of, agentId: "b" },
  ];
  const misses = { since: 0, rows, alerts: { then: "report" as const, below: 94, least: 100 } };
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
