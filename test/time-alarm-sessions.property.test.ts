import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { fake, nodeState, objects } from "./node-worker.ts";
import type { Agent, Control } from "./node-worker.ts";
import { Sessions } from "../src/sessions-db.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const batch = fc.record({
  arming: fc.integer({ min: 1, max: 6 }),
  waiting: fc.nat(6),
  copying: fc.nat(6),
  fail: fc.constantFrom("alarm", "list", "agent", "none"),
  restart: fc.boolean(),
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("one alarm answers every overlapping copy, including on failure; the next batch gets a fresh copy", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await fc.assert(
    fc.asyncProperty(fc.array(batch, { minLength: 1, maxLength: 5 }), async (batches) => {
      using database = new DatabaseSync(":memory:");
      const ctx = nodeState("sessions", nodeSql(database));
      const open = () => new Sessions(ctx, fake<Env>({ OWNER: "ada" }));
      let sessions = open();
      for (const { arming, waiting, copying, fail, restart } of batches) {
        const armed = Promise.withResolvers<void>();
        const listed = Promise.withResolvers<void>();
        const setAlarm = vi.fn(() => armed.promise);
        ctx.storage.setAlarm = setAlarm;
        const failure = new Error(fail);
        const sessionsAgents = vi.fn(async () => {
          await listed.promise;
          return {
            agents: [
              {
                id: "a",
                name: "Example",
                task: "Count",
                model: "m",
                status: "running",
                createdAt: 1,
                updatedAt: 1,
                usageCost: 0,
                sandbox: true,
              },
            ],
            full: true,
          };
        });
        const sessionRows = vi.fn(async () => {
          if (fail === "agent") {
            throw failure;
          }
          return { messages: [], toolCalls: [], through: -1, complete: true };
        });
        objects.Control.getByName.mockClear().mockReturnValue(fake<Control>({ sessionsAgents }));
        objects.Agent.getByName.mockClear().mockReturnValue(fake<Agent>({ sessionRows }));
        if (restart) {
          sessions = open();
        }
        await sessions.alarm();
        const join = (length: number) =>
          Array.from({ length }, () => sessions.copy("ada").catch((error: unknown) => error));
        const replies = join(arming);
        expect(sessionsAgents).not.toHaveBeenCalled();
        if (fail === "alarm") {
          armed.reject(failure);
        } else {
          armed.resolve();
          await armed.promise;
          replies.push(...join(waiting));
          const work = sessions.alarm();
          replies.push(...join(copying));
          if (fail === "list") {
            listed.reject(failure);
          } else {
            listed.resolve();
          }
          await work;
        }
        const expected =
          fail === "alarm" || fail === "list" ? failure : fail === "agent" ? ["a"] : [];
        expect(await Promise.race([Promise.all(replies), setImmediate("unanswered")])).toEqual(
          replies.map(() => expected),
        );
        await sessions.alarm();
        expect(setAlarm).toHaveBeenCalledTimes(1);
        expect(sessionsAgents).toHaveBeenCalledTimes(fail === "alarm" ? 0 : 1);
        expect(sessionRows).toHaveBeenCalledTimes(fail === "alarm" || fail === "list" ? 0 : 1);
      }
    }),
  );
});

it("recovers a pending copy/trim/archive pass after DO eviction between setAlarm and alarm", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  using database = new DatabaseSync(":memory:");
  const ctx = nodeState("sessions", nodeSql(database));
  ctx.storage.setAlarm = vi.fn(async () => {});
  const listed = Promise.withResolvers<void>();
  const sessionsAgents = vi.fn(async () => {
    await listed.promise;
    return {
      agents: [
        {
          id: "a",
          name: "Example",
          task: "Count",
          model: "m",
          status: "idle",
          createdAt: 1,
          updatedAt: 1,
          usageCost: 0,
          sandbox: true,
        },
      ],
      full: true,
    };
  });
  const sessionRows = vi.fn(async () => ({
    messages: [],
    toolCalls: [],
    through: 5,
    complete: true,
  }));
  objects.Control.getByName.mockClear().mockReturnValue(fake<Control>({ sessionsAgents }));
  objects.Agent.getByName.mockClear().mockReturnValue(fake<Agent>({ sessionRows }));

  const env = fake<Env>({ OWNER: "ada" });
  const beforeEviction = new Sessions(ctx, env);
  // Arm the alarm, then simulate DO eviction before alarm() fires.
  void beforeEviction.copy("ada");
  await Promise.resolve();
  expect(sessionsAgents).not.toHaveBeenCalled();

  const afterEviction = new Sessions(ctx, env);
  const alarmWork = afterEviction.alarm();
  // A caller arriving while the recovered alarm is running joins the in-flight pass.
  const joined = afterEviction.copy("ada");
  listed.resolve();
  await alarmWork;
  expect(await joined).toEqual([]);
  expect(sessionsAgents).toHaveBeenCalledTimes(1);
  expect(sessionRows).toHaveBeenCalledTimes(1);

  // Subsequent spurious alarm is a no-op because durable pending state was cleared.
  await afterEviction.alarm();
  expect(sessionsAgents).toHaveBeenCalledTimes(1);
});
