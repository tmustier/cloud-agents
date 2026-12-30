import { TrialHandoff } from "../src/sandbox-trial.ts";
import { expect, it, vi } from "vite-plus/test";
import { Control, fake, nodeState } from "./node-worker.ts";
import { sandboxChoice } from "../web/sandbox-choice.ts";
import { fc } from "./property.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", PROFILE_KEY: "ab".repeat(32) });
const key = { type: "api_key", key: "example" } as const;
const provider = fc.constantFrom("cloudflare", "sailbox", "e2b");
const setup = fc.record({
  defaultProvider: provider,
  draw: fc.constantFrom(0, 1 / 3, 2 / 3),
  trial: fc.boolean(),
  e2b: fc.boolean(),
  sailbox: fc.boolean(),
  profile: fc.boolean(),
  model: fc.constantFrom("antigravity/pro", "test", "anthropic/claude"),
});

it("offers the same automatic assignment and explicit overrides as Control, pinned across replay", async () => {
  await fc.assert(
    fc.property(setup, ({ defaultProvider, trial, e2b, sailbox, profile, model, draw }) => {
      const state = nodeState("control");
      const c = new Control(state, env);
      const chrome = profile ? { id: "abc", name: "work" } : undefined;
      if (chrome) {
        state.storage.kv.put("profile:work", chrome);
      }
      c.putCredential(owner, "e2b", key);
      c.putCredential(owner, "sailbox", key);
      c.setSandboxProvider(defaultProvider);
      if (trial) {
        c.setSandboxTrial(Date.now() + 60_000);
      }
      if (!e2b) {
        c.deleteCredential(owner, "e2b");
      }
      if (!sailbox) {
        c.deleteCredential(owner, "sailbox");
      }
      const settings = c.sandboxProvider();
      const saved = [];
      for (const picked of [undefined, "cloudflare", "e2b", "sailbox"] as const) {
        const { automatic, conflict } = sandboxChoice(settings, picked, chrome?.name, model);
        const args = {
          owner,
          requester: owner,
          name: "example",
          task: "work",
          model,
          profile: chrome,
          requestId: picked ?? "auto",
          sandboxProvider: picked,
        };
        if (conflict) {
          expect(() => c.spawnAgent(args)).toThrow(/API key|cannot run/);
          continue;
        }
        const spawn = () => {
          const rng = vi.spyOn(Math, "random").mockReturnValue(draw);
          try {
            return c.spawnAgent(args);
          } finally {
            rng.mockRestore();
          }
        };
        const { record } = spawn();
        const expected = picked ?? automatic;
        if (expected === "random") {
          expect(record.sandboxTrial).toBe(["cloudflare", "e2b", "sailbox"][draw * 3]);
          expect(record.sandboxProvider).toBe(record.sandboxTrial);
        } else {
          expect(record.sandboxTrial).toBeUndefined();
          expect(record.sandboxProvider).toBe(expected);
        }
        saved.push({ args, record });
      }
      c.setSandboxTrial(null);
      c.setSandboxProvider("cloudflare");
      c.deleteCredential(owner, "e2b");
      c.deleteCredential(owner, "sailbox");
      const restarted = new Control(state, env);
      for (const { args, record } of saved) {
        const replay = restarted.spawnAgent({ ...args, sandboxProvider: "e2b" });
        expect(replay.created).toBe(false);
        expect([
          replay.record.id,
          replay.record.sandboxProvider,
          replay.record.sandboxTrial,
        ]).toEqual([record.id, record.sandboxProvider, record.sandboxTrial]);
      }
    }),
  );
});

it("coalesces provider moves after earlier work settles and either admits or rejects all queued tools together", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(fc.boolean(), { maxLength: 9 }),
      fc.array(fc.boolean(), { minLength: 1, maxLength: 9 }),
      fc.boolean(),
      async (scheduler, early, late, failed) => {
        const handoff = new TrialHandoff();
        let working = 0;
        let moves = 0;
        let moved = false;
        const before = early.map((fails, i) =>
          handoff.run(async () => {
            working++;
            await scheduler.schedule(Promise.resolve(), `tool ${i}`);
            working--;
            if (fails) {
              throw new Error("tool failed");
            }
          }),
        );
        const move = () =>
          handoff.move(async () => {
            moves++;
            expect(working).toBe(0);
            await scheduler.schedule(Promise.resolve(), "workspace saved");
            if (failed) {
              throw new Error("save failed");
            }
            moved = true;
          });
        const first = move();
        let admitted = 0;
        const pending = late.map((duplicate) =>
          duplicate
            ? move()
            : handoff.run(async () => {
                expect(moved).toBe(true);
                admitted++;
              }),
        );
        const settles = Promise.allSettled([first, ...pending, ...before]);
        await scheduler.waitIdle();
        const result = await settles;
        expect(moves).toBe(1);
        expect(admitted).toBe(failed ? 0 : late.filter((x) => !x).length);
        expect(result.map((x) => x.status === "rejected")).toEqual([
          failed,
          ...late.map(() => failed),
          ...early,
        ]);
        await handoff.move(async () => {
          moves++;
        });
        expect(moves).toBe(2);
      },
    ),
  );
});
