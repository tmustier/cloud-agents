import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { parseFinding, watchedCalls, Watchdog, WATCHDOG_TIMING } from "../src/watchdog.ts";
import type { RunningCall, Watchable, Watched } from "../src/watchdog.ts";

const MINUTE = 60_000;
const pass = (minutes: number) => vi.advanceTimersByTimeAsync(minutes * MINUTE);
type Entry = Watchable<number>["entriesFrom"] extends (min: number) => AsyncIterable<infer One>
  ? One
  : never;

const USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** An agent whose model answers `verdict`, and what the watchdog did to it. */
function agent() {
  const entries: Array<Entry> = [];
  const running: Array<RunningCall<number>> = [];
  const did: Array<[string, string]> = [];
  const asked: Array<Context> = [];
  const state = {
    verdict: "OK",
    first: 0,
    isWorking: true,
    whileAsking: () => {},
  };
  let kept: Watched | undefined;
  const add = (kind: string, model: Entry["model"], source?: string) => {
    entries.push({
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- pi-durable exports no EntryId parser.
      id: entries.length as Entry["id"],
      kind,
      ...(source !== undefined && { data: { source } }),
      ...(model !== undefined && { model }),
    });
  };
  const watchable: Watchable<number> = {
    kept: { get: () => kept, put: (watched) => (kept = watched) },
    work: async () => (state.isWorking ? { first: state.first, running, partial: "" } : undefined),
    async *entriesFrom(min) {
      yield* entries.slice(min);
    },
    async *entriesBack() {
      yield* entries.toReversed();
    },
    ask: async (context) => {
      asked.push(context);
      state.whileAsking();
      return state.verdict;
    },
    note: async (text) => {
      did.push(["note", text]);
      return true;
    },
    stop: async (calls) => {
      did.push(["stop", calls.join()]);
      running.splice(0);
    },
    onError: (error) => {
      throw error;
    },
  };
  return {
    state,
    running,
    did,
    prompt: () => JSON.stringify(asked.at(-1)?.messages),
    asked,
    watchable,
    hears: (text: string, source = "user") =>
      add("cloud.message", [{ role: "user", content: text, timestamp: 0 }], source),
    calls: (count: number, command = "npm test") => {
      for (let n = 0; n < count; n++) {
        const id = `call-${entries.length}`;
        add("pi.assistant", [
          {
            role: "assistant",
            content: [{ type: "toolCall", id, name: "bash", arguments: { command } }],
            api: "anthropic-messages",
            provider: "anthropic",
            model: "m",
            usage: USAGE,
            stopReason: "toolUse",
            timestamp: 0,
          },
        ]);
        add("pi.tool-result", [
          {
            role: "toolResult",
            toolCallId: id,
            toolName: "bash",
            content: [{ type: "text", text: "Missing module" }],
            isError: true,
            timestamp: 0,
          },
        ]);
      }
    },
  };
}

describe("the watchdog", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("nudges an agent in a loop at most twice, and starts afresh at a new message", async () => {
    const one = agent();
    one.hears("Fix the import");
    const watchdog = new Watchdog(one.watchable);
    watchdog.watch(true);
    one.state.verdict = "STUCK: runs the same failing test, read the import first";
    one.calls(5);
    await pass(14);
    expect(one.asked).toEqual([]);
    await pass(2);
    expect(one.did).toEqual([["note", expect.stringContaining("read the import first")]]);
    for (const expected of ["Fix the import", "npm test", "(FAILED)"]) {
      expect(one.prompt()).toContain(expected);
    }
    for (let n = 0; n < 6; n++) {
      one.calls(5);
      await pass(10);
    }
    expect(one.did.map(([what]) => what)).toEqual(["note", "note"]);
    const checks = one.asked.length;
    one.calls(5);
    await pass(20);
    expect(one.asked).toHaveLength(checks);

    one.hears("All checks passed", "webhook");
    one.calls(5);
    await pass(20);
    expect(one.did).toHaveLength(2);
    one.hears("Try the other package");
    one.calls(5);
    await pass(20);
    expect(one.did.map(([what]) => what)).toEqual(["note", "note", "note"]);
    expect(one.prompt()).not.toContain("Fix the import");
  });

  it("says nothing to an agent, however long it works, unless the model finds it stuck", async () => {
    const one = agent();
    one.hears("Fix the import");
    new Watchdog(one.watchable).watch(true);
    for (let n = 0; n < 5; n++) {
      one.calls(5);
      await pass(10);
    }
    expect(one.asked.length).toBeGreaterThan(3);
    one.state.verdict = "STUCK: looks odd";
    one.calls(2);
    await pass(10);
    expect(one.did).toEqual([]);
  });

  it("stops a call that hangs, once per message, also shortly after a nudge", async () => {
    const one = agent();
    const hang = () =>
      one.running.push({
        id: 7,
        call: 'bash: {"command":"npm start"}',
        startedAt: Date.now(),
        output: "Listening on 3000",
        outputSize: 17,
      });
    one.hears("Start the server");
    one.calls(1, "npm start");
    new Watchdog(one.watchable).watch(true);
    hang();
    one.state.verdict = "HUNG: the server never ends, run it in the background";
    await pass(9);
    expect(one.asked).toEqual([]);
    await pass(2);
    expect(one.did).toEqual([
      ["note", expect.stringContaining("run it in the background")],
      ["stop", "7"],
    ]);
    expect(one.prompt()).toContain("npm start");
    expect(one.prompt()).toMatch(/no new output for at least (9|10)/);
    hang();
    await pass(40);
    expect(one.did).toHaveLength(2);
  });

  it("leaves the call alone if the run cannot take the interruption", async () => {
    const one = agent();
    one.state.first = 17;
    one.state.verdict = "HUNG: sleeps";
    one.running.push({ id: 1, call: "bash: {}", startedAt: Date.now(), output: "", outputSize: 0 });
    const note = vi.spyOn(one.watchable, "note").mockResolvedValue(false);
    new Watchdog(one.watchable).watch(true);
    await pass(11);
    expect(note).toHaveBeenCalledWith(expect.any(String), one.state.first);
    expect(one.did).toEqual([]);
  });

  it("does nothing with an answer that comes after a new message or the end of the run", async () => {
    for (const change of ["message", "end", "return"]) {
      const one = agent();
      one.hears("Fix the import");
      const watchdog = new Watchdog(one.watchable);
      watchdog.watch(true);
      const isCall = change === "return";
      one.state.verdict = isCall ? "HUNG: sleeps" : "STUCK: loops";
      if (isCall) {
        const call = { call: "bash: {}", startedAt: Date.now(), output: "" };
        one.running.push({ id: 1, ...call, outputSize: 0 });
      } else {
        one.calls(5);
      }
      one.state.whileAsking = () => {
        if (change === "message") {
          one.hears("Something else");
        } else if (change === "end") {
          one.state.isWorking = false;
        } else {
          one.running.splice(0);
        }
      };
      await pass(16);
      expect(one.asked.length).toBeGreaterThan(0);
      expect(one.did).toEqual([]);
      watchdog.watch(false);
    }
  });

  it("knows when a call last printed, and that a silent one never did", async () => {
    const one = agent();
    one.hears("Run the tests");
    const watchdog = new Watchdog(one.watchable);
    watchdog.watch(true);
    const call = { call: "bash: {}", startedAt: Date.now(), output: "" };
    one.running.push({ id: 1, ...call, outputSize: 0 }, { id: 2, ...call, outputSize: 40 });
    await vi.advanceTimersByTimeAsync(WATCHDOG_TIMING.tickMs);
    const printed = Date.now();
    await pass(4);
    expect(watchdog.printedAt(1)).toBeUndefined();
    expect(watchdog.printedAt(2)).toBe(printed);
    watchdog.watch(false);
    expect(watchdog.printedAt(2)).toBeUndefined();
  });

  it("stops looking while the agent rests", async () => {
    const one = agent();
    one.hears("Fix the import");
    const watchdog = new Watchdog(one.watchable);
    const work = vi.spyOn(one.watchable, "work");
    watchdog.watch(true);
    watchdog.watch(true);
    await vi.advanceTimersByTimeAsync(WATCHDOG_TIMING.tickMs * 2);
    expect(work).toHaveBeenCalledTimes(2);
    watchdog.watch(false);
    await pass(10);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("keeps the newest steps when there are too many to read", async () => {
    const one = agent();
    one.hears("Fix the import");
    new Watchdog(one.watchable).watch(true);
    one.calls(1, "the first command");
    one.calls(400, "x".repeat(500));
    one.calls(1, "the last command");
    await pass(16);
    expect(one.prompt()).toContain("the last command");
    expect(one.prompt()).toContain("earlier steps left out");
    expect(one.prompt()).not.toContain("the first command");
    expect(one.prompt().length).toBeLessThan(120_000);
  });
});

it("reads only an answer that begins with a finding", () => {
  expect(parseFinding("STUCK: it repeats")).toEqual({ kind: "stuck", reason: "it repeats" });
  expect(parseFinding(" hung - it sleeps")).toMatchObject({ kind: "hung" });
  expect(parseFinding("OK")).toBeUndefined();
  expect(parseFinding("The agent is not STUCK: fine")).toBeUndefined();
});

it("reads one assistant entry per watched round, not a transcript page for each call on each tick", async () => {
  const read = vi.fn(async (id: number) => ({
    model: [
      {
        role: "assistant" as const,
        api: "anthropic-messages",
        provider: "anthropic",
        model: "m",
        usage: USAGE,
        stopReason: "toolUse" as const,
        timestamp: 0,
        content: ["a", "b", "a"].map((key, position) => ({
          type: "toolCall" as const,
          name: "read",
          id: key,
          arguments: { path: `${id}-${key}-${position}` },
        })),
      },
    ],
  }));
  const label = watchedCalls(read);
  for (let tick = 0; tick < 20; tick++) {
    expect(await label(9473, "a")).toContain("9473-a-0");
    expect(await label(9473, "b")).toContain("9473-b");
  }
  expect(await label(9500, "a")).toContain("9500-a");
  expect(read.mock.calls).toEqual([[9473], [9500]]);
});
