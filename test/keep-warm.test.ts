import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { RENEW_AFTER_MS, renewalsThatPay, restsIn, shareOf, warmRules } from "../src/keep-warm.ts";
import type { RestKind, Rests } from "../src/keep-warm.ts";
import { KeepWarm } from "../src/keep-warm-jobs.ts";
import type { Answered } from "../src/miss-counter.ts";
import { SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const jobs = vi.hoisted(() => new Map<string, number>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      jobs: {
        push: async ({ id, time }: { id: string; time: number }) => void jobs.set(id, time),
        get: (id: string) => jobs.get(id),
      },
    };
  },
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2027-01-01T12:00:00Z");
const OPUS = { input: 4, cacheRead: 0.2 };

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => {
  vi.useRealTimers();
  jobs.clear();
});

const own: RestKind = { project: "maps", isHelper: false, turns: 6 };
/** `count` pauses of which `back[n]` ended after renewal n + 1 and before the next. */
const paused = (kind: RestKind, count: number, back: Array<number>): Rests[number] => {
  let waiting = count;
  return {
    ...kind,
    returns: back.map((ended) => {
      const one = { waiting, back: ended };
      waiting -= ended;
      return one;
    }),
  };
};

it("weighs a renewal against writing the chat again", () => {
  expect(shareOf(OPUS)).toBeCloseTo(0.2 / 7.8);
  expect(shareOf({ input: 0, cacheRead: 0 })).toBe(1);
});

it("keeps warm while enough agents of the kind go on, also past an hour when few do", () => {
  const often = [paused(own, 1000, [200, 0, 200, 1])];
  expect(renewalsThatPay(often, own, shareOf(OPUS))).toBe(3);
  expect(renewalsThatPay([paused(own, 1000, [5, 5, 5])], own, shareOf(OPUS))).toBe(0);
  expect(renewalsThatPay([], own, shareOf(OPUS))).toBe(0);
});

it("goes by the wider kind where a project has few pauses of its own", () => {
  const rests = [paused(own, 1000, [300, 100]), paused({ ...own, project: "art" }, 2, [0, 0])];
  expect(renewalsThatPay(rests, { ...own, project: "art" }, shareOf(OPUS))).toBe(2);
  expect(renewalsThatPay(rests, { ...own, project: "unseen" }, shareOf(OPUS))).toBe(2);
  const quiet = [paused(own, 1000, [300, 100]), paused({ ...own, project: "art" }, 3000, [0, 0])];
  expect(renewalsThatPay(quiet, { ...own, project: "art" }, shareOf(OPUS))).toBe(0);
});

it("says for how long each kind is kept warm", () => {
  const [rule] = warmRules([paused(own, 1000, [200, 200, 0])], shareOf(OPUS));
  expect(rule).toEqual({ ...own, pauses: 1000, back: 400, hours: (2 * 55 + 60) / 60 });
});

/** What keeping warm for `renewals` is worth for one pause, in writes of the chat. */
function worthOf(chances: ReadonlyArray<number>, share: number, renewals: number): number {
  let worth = 0;
  let still = 1;
  for (const chance of chances.slice(0, renewals)) {
    worth += still * (chance - share);
    still *= 1 - chance;
  }
  return worth;
}

it("stops where it is worth most, whatever the pauses were like", () => {
  const count = 1e9;
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 24 }),
      fc.integer({ min: 1, max: 40 }),
      (percents, percent) => {
        const share = percent / 100 + 0.001;
        let waiting = count;
        const returns = percents.map((chance) => {
          const one = { waiting, back: Math.round((waiting * chance) / 100) };
          waiting -= one.back;
          return one;
        });
        const pays = renewalsThatPay([{ ...own, returns }], own, share);
        const chances = returns.map(({ waiting: all, back }) => back / all);
        const best = Math.max(...chances.map((_, at) => worthOf(chances, share, at + 1)), 0);
        expect(worthOf(chances, share, pays)).toBeCloseTo(best, 5);
      },
    ),
  );
});

it("learns from the pauses of Claude agents, each with the messages it got so far", () => {
  const sql = nodeSql();
  expect(new SessionStore(sql)).toBeDefined();
  const agent = (id: string, parent: string | null, archived: number | null) =>
    sql.exec(
      `INSERT INTO agents (agent_id, name, task, model, status, project, parent_id, archived_at, created_at, updated_at, cost)
       VALUES (?, '', '', '', '', 'maps', ?, ?, 0, 0, 0)`,
      id,
      parent,
      archived,
    );
  const asked = (id: string, entry: number, hoursAgo: number, model = "anthropic/opus") =>
    sql.exec(
      `INSERT INTO messages (agent_id, entry, seq, kind, at, role, model, text, input_tokens, cache_read_tokens, cache_write_tokens)
       VALUES (?, ?, 0, 'pi.assistant', ?, 'assistant', ?, '', 1, 0, 0)`,
      id,
      entry,
      NOW - hoursAgo * HOUR,
      model,
    );
  const turn = (id: string, entry: number, hoursAgo: number) =>
    sql.exec(
      `INSERT INTO turns (agent_id, first_entry, started_at, ended_at, model_calls, tool_results, cost)
       VALUES (?, ?, ?, ?, 1, 0, 0)`,
      id,
      entry,
      NOW - hoursAgo * HOUR,
      NOW - hoursAgo * HOUR,
    );
  agent("mine", null, null);
  turn("mine", 1, 10);
  asked("mine", 2, 10);
  asked("mine", 3, 9.9);
  turn("mine", 4, 7.4);
  asked("mine", 5, 7.4);
  agent("helper", "mine", NOW - 7.9 * HOUR);
  turn("helper", 1, 10);
  asked("helper", 2, 10);
  agent("gpt", null, null);
  asked("gpt", 1, 10, "openai-codex/gpt");
  const rests = restsIn(sql, NOW);
  expect(rests.map(({ returns, ...kind }) => [kind, returns.slice(0, 3)])).toEqual([
    [
      { project: "maps", isHelper: false, turns: 1 },
      [
        { waiting: 1, back: 0 },
        { waiting: 1, back: 1 },
      ],
    ],
    [
      { project: "maps", isHelper: false, turns: 2 },
      [
        { waiting: 1, back: 0 },
        { waiting: 1, back: 0 },
        { waiting: 1, back: 0 },
      ],
    ],
    [
      { project: "maps", isHelper: true, turns: 1 },
      [
        { waiting: 1, back: 0 },
        { waiting: 1, back: 0 },
      ],
    ],
  ]);
});

/** A chat that was last answered now, and what its job does from then on. */
function setUp(pays: number, provider = "anthropic") {
  const asked: Answered = {
    session: "s",
    at: NOW,
    provider,
    model: "m",
    start: 1,
    pictures: 0,
    instructions: "",
    tools: "",
    prompt: 1000,
  };
  const chat = { last: asked, isBusy: false, isHit: true, renewals: 0 };
  const warm = new KeepWarm({
    last: () => chat.last,
    isBusy: async () => chat.isBusy,
    pays: async (renewals) => renewals < pays,
    renew: async () => {
      chat.renewals += 1;
      chat.last = { ...chat.last, at: Date.now(), restedAt: chat.last.restedAt ?? chat.last.at };
      return chat.isHit;
    },
  });
  /** Runs the job whenever it is due until `hours` from the start, late by `late`. */
  const until = async (hours: number, late = 0) => {
    for (let at = jobs.get("keep-warm"); at !== undefined; at = jobs.get("keep-warm")) {
      if (at > NOW + hours * HOUR) {
        return;
      }
      vi.setSystemTime(Math.max(at, Date.now()) + late);
      const outcome = await warm.onJob();
      jobs.delete("keep-warm");
      if (
        outcome !== undefined &&
        "rescheduleAt" in outcome &&
        outcome.rescheduleAt !== undefined
      ) {
        jobs.set("keep-warm", Number(outcome.rescheduleAt));
      }
    }
  };
  return { chat, warm, until };
}

it("renews five minutes before the hour is over, as often as it pays, then lets go", async () => {
  const { chat, warm, until } = setUp(3);
  await warm.arm();
  expect(jobs.get("keep-warm")).toBe(NOW + RENEW_AFTER_MS);
  await until(24);
  expect(chat.renewals).toBe(3);
  expect(jobs.size).toBe(0);
});

it("waits for the latest answer, and while the agent is at work", async () => {
  const { chat, warm, until } = setUp(1);
  await warm.arm();
  chat.last = { ...chat.last, at: NOW + 30 * MINUTE };
  await until(1);
  expect(chat.renewals).toBe(0);
  expect(jobs.get("keep-warm")).toBe(NOW + 85 * MINUTE);
  chat.isBusy = true;
  await until(1.45);
  expect(chat.renewals).toBe(0);
  chat.isBusy = false;
  await until(24);
  expect(chat.renewals).toBe(1);
});

it("leaves a cache alone that is gone, that missed or that isn't Claude's", async () => {
  const gone = setUp(3);
  await gone.warm.arm();
  await gone.until(24, 6 * MINUTE);
  expect(gone.chat.renewals).toBe(0);
  vi.setSystemTime(NOW);
  const missed = setUp(3);
  missed.chat.isHit = false;
  await missed.warm.arm();
  await missed.until(24);
  expect(missed.chat.renewals).toBe(1);
  const gpt = setUp(3, "openai-codex");
  await gpt.warm.arm();
  expect(jobs.size).toBe(0);
});
