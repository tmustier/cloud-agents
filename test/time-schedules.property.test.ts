import { rejects } from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { parseNewSchedule } from "../src/schedule.ts";
import type { Schedule, ScriptEnd } from "../src/schedule.ts";
import { Schedules } from "../src/schedules.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const alarms = vi.hoisted(() => new Map<string, number>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      jobs: {
        push: async ({ id, time }: { id: string; time: number }) => void alarms.set(id, time),
        cancel: async (id: string) => alarms.delete(id),
        get: (id: string) => alarms.get(id),
      },
    };
  },
}));

const MINUTE = 60_000;
const START = Date.UTC(2028, 1, 29, 10, 7);

const look = vi.fn(async (): Promise<ScriptEnd | "gone"> => ({
  exitCode: 0,
  output: "news",
  errors: "",
}));
const wake = vi.fn<(id: string, text: string) => Promise<void>>();
const unanswered = vi.fn(async (): Promise<Array<string>> => []);
const changed = vi.fn(async (_rows: Array<Schedule>) => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

async function fixture({
  minutes,
  once = false,
  script = false,
}: {
  minutes: number;
  once?: boolean;
  script?: boolean;
}) {
  vi.setSystemTime(START);
  const db = new DatabaseSync(":memory:");
  const attempts = new Set<string>();
  const heard = new Map<string, string>();
  const options = {
    sql: nodeSql(db),
    machine: {
      start: async (attempt: string) => void attempts.add(attempt),
      look: look.mockReset(),
      kill: async () => {},
      rest: async () => {},
    },
    wake: wake.mockReset().mockImplementation(async (id, text) => void heard.set(id, text)),
    unanswered: unanswered.mockReset(),
    changed: changed.mockReset(),
  };
  let schedules = new Schedules(options);
  const { id } = await schedules.add(
    parseNewSchedule(
      {
        message: "Look",
        ...(once ? { in_minutes: minutes } : { every_minutes: minutes }),
        ...(script && { script: "echo news" }),
      },
      "UTC",
      START,
    ),
  );
  const fire = async () => {
    const outcome = await schedules.onJob({
      attempt: 1,
      job: {
        id,
        time: alarms.get(id) ?? Date.now(),
        fn: "due",
        createdAt: START / 1000,
        capability: "cloud-agent-schedules",
        singleflight: true,
        exclusive: false,
        recoveryLoop: false,
        payload: undefined,
        retry: undefined,
      },
    });
    if (typeof outcome === "object") {
      alarms.set(id, outcome.rescheduleAt);
    } else {
      alarms.delete(id);
    }
  };
  return {
    id,
    attempts,
    heard,
    options,
    fire,
    at: (now: number) => vi.setSystemTime(now),
    row: () => schedules.list()[0],
    pause: (paused: boolean) => schedules.pause(id, paused),
    run: () => schedules.run(id),
    restart: async () => {
      alarms.clear();
      schedules = new Schedules(options);
      await schedules.onStart();
    },
    close: () => {
      alarms.clear();
      db.close();
    },
  };
}

const interval = fc.integer({ min: 1, max: 7 * 1440 });
const action = fc.constantFrom(
  "run",
  "fire",
  "later",
  "earlier",
  "pause",
  "resume",
  "restart",
  "due",
);

it("pause, resume, manual runs, stale alarms and clock changes never repeat a consumed slot or lose a new wake", async () => {
  await fc.assert(
    fc.asyncProperty(
      interval,
      fc.array(action, { minLength: 1, maxLength: 25 }),
      async (minutes, actions) => {
        const app = await fixture({ minutes });
        const period = minutes * MINUTE;
        let now = START;
        let next = START + period;
        let paused = false;
        let runs = 0;
        try {
          for (const op of actions) {
            if (op === "earlier" || op === "later") {
              now += op === "earlier" ? -period : period;
              app.at(now);
            } else if (op === "restart") {
              await app.restart();
            } else if (op === "pause" || op === "resume") {
              if (paused !== (op === "pause")) {
                paused = !paused;
                while (next <= now) {
                  next += period;
                }
              }
              expect(await app.pause(paused)).toBe(true);
            } else {
              if (op === "due") {
                now = Math.max(next, now);
                app.at(now);
              }
              if (op === "run") {
                expect(await app.run()).toBe("started");
              }
              await app.fire();
              if (op === "run" || (!paused && now >= next)) {
                runs++;
                while (next <= now) {
                  next += period;
                }
              }
            }
            expect(app.heard.size).toBe(runs);
            expect(app.row()?.runs?.all ?? 0).toBe(runs);
            expect(app.row()?.isPaused === true).toBe(paused);
            expect(alarms.get(app.id)).toBe(paused ? undefined : next);
          }
        } finally {
          app.close();
        }
      },
    ),
  );
});

it("a running script survives machine loss and an interrupted delivery, with the same news and only one receipt", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        minutes: interval,
        once: fc.boolean(),
        manual: fc.boolean(),
        pause: fc.boolean(),
        lost: fc.nat(2),
        clockChange: fc.integer({ min: -MINUTE, max: 60 * MINUTE }),
        interrupted: fc.boolean(),
      }),
      async ({ minutes, once, manual, pause, lost, clockChange, interrupted }) => {
        const app = await fixture({ minutes, once, script: true });
        const { machine } = app.options;
        try {
          if (manual) {
            expect(await app.run()).toBe("started");
          }
          const due = manual ? START : START + minutes * MINUTE;
          app.at(due);
          await app.fire();
          expect(await app.pause(pause)).toBe(!once);
          expect(await app.run()).toBe("running");
          for (let i = 0; i < lost; i++) {
            machine.look.mockResolvedValueOnce("gone");
            await app.fire();
            await app.restart();
            app.at(alarms.get(app.id) ?? due);
            await app.fire();
          }
          expect(app.attempts.size).toBe(lost + 1);
          if (interrupted) {
            wake.mockRejectedValueOnce(new Error("interrupted"));
            await rejects(app.fire(), /interrupted/);
            machine.look.mockResolvedValue("gone");
            await app.restart();
          }
          const end = Date.now() + clockChange;
          app.at(end);
          changed.mockRejectedValueOnce(new Error("lost receipt"));
          await rejects(app.fire(), /lost receipt/);
          await app.restart();
          await app.fire();
          expect(wake).toHaveBeenCalledTimes(interrupted ? 2 : 1);
          expect(wake.mock.calls.at(-1)).toEqual(wake.mock.calls[0]);
          expect(app.heard.size).toBe(1);
          expect(app.attempts.size).toBe(lost + 1);
          if (once) {
            expect(app.row()).toBeUndefined();
          } else {
            expect(app.row()?.runs).toEqual({ all: 1, woke: 1 });
            expect(app.row()?.nextAt).toBeGreaterThan(Math.max(due, end));
          }
          expect(alarms.get(app.id)).toBe(once || pause ? undefined : app.row()?.nextAt);
        } finally {
          app.close();
        }
      },
    ),
  );
});

it("only news and the first of a run of failures wake the agent, even across skipped runs and restarts", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom("failed", "woke", "quiet", "skipped"), {
        minLength: 1,
        maxLength: 15,
      }),
      async (results) => {
        const app = await fixture({ minutes: 1, script: true });
        let failing = false;
        let runs = 0;
        let news = 0;
        let wakes = 0;
        try {
          for (const [i, result] of results.entries()) {
            const at = START + (i + 1) * MINUTE;
            app.at(at);
            if (result === "skipped") {
              app.options.unanswered.mockResolvedValueOnce([`schedule:${app.id}:previous`]);
            } else {
              app.options.machine.look.mockResolvedValueOnce({
                exitCode: result === "failed" ? 1 : 0,
                output: result === "woke" ? "found it" : " \n",
                errors: "report",
              });
              await app.fire();
              runs++;
              if (result === "woke") {
                news++;
              }
              if (result === "woke" || (result === "failed" && !failing)) {
                wakes++;
              }
              failing = result === "failed";
            }
            await app.fire();
            await app.restart();
            expect(app.heard.size).toBe(wakes);
            expect(app.attempts.size).toBe(runs);
            expect(app.row()?.last).toMatchObject({ at, result });
            expect(app.row()?.runs ?? { all: 0, woke: 0 }).toEqual({ all: runs, woke: news });
            expect(alarms.get(app.id)).toBe(at + MINUTE);
          }
        } finally {
          app.close();
        }
      },
    ),
  );
});
