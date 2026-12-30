import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { PlanLimits } from "../src/plan-limits.ts";
import { nodeSql } from "./node-sql.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

const now = Date.UTC(2028, 1, 29, 12);
const env = fake<Env>({ OWNER: "ada", TIME_ZONE: "UTC" });
const owner = "ada";
const provider = "opencode-go";
const scheduler = { wait: () => new Promise<void>(() => {}) };
const reading = fc.record({
  provider: fc.constantFrom("anthropic", "antigravity", "openai-codex", "radius"),
  age: fc.nat(10),
  windows: fc.array(
    fc.record({
      hours: fc.constantFrom(5, 168),
      used: fc.nat(100).map((percent) => percent / 100),
      resetsAt: fc.constantFrom(now - 1, now, now + 1, now + 100),
    }),
    { maxLength: 2 },
  ),
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a restart or a late answer cannot undo a newer reading, resurrect an expired plan or leak it to a different owner", async () => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal("scheduler", scheduler);
  using database = new DatabaseSync(":memory:");
  const sql = nodeSql(database);
  await fc.assert(
    fc.asyncProperty(fc.array(reading, { minLength: 1 }), async (readings) => {
      const state = nodeState("control", sql);
      const control = new Control(state, env);
      const old = { at: now - 10, windows: [{ hours: 5, used: 0.4, resetsAt: now + 1 }] };
      state.storage.kv.put(`claudeLimits:${owner}`, old);
      const model = new Map<string, PlanLimits>([["anthropic", old]]);
      for (const { provider: id, age, windows } of readings) {
        const at = now - age;
        const next = { at, windows };
        control.keepPlanLimits(owner, { [id]: next });
        control.keepPlanLimits(owner, { [id]: next });
        if ((model.get(id)?.at ?? 0) < at) {
          model.set(id, next);
        }
      }
      const expected = new Map<string, PlanLimits>();
      for (const [id, { at, windows }] of model) {
        const active = windows.filter((window) => now < window.resetsAt);
        if (active.length > 0) {
          expected.set(id, { at, windows: active });
        }
      }
      const reopened = new Control(state, env);
      expect(await reopened.planLimits(owner)).toEqual({
        ...(expected.get("anthropic") ?? { at: 0, windows: [] }),
        plans: Object.fromEntries(expected),
        unread: [],
      });
      expect((await reopened.planLimits("ben")).plans).toEqual({});
      for (const [id, latest] of model) {
        reopened.deleteCredential(owner, id);
        reopened.keepPlanLimits(owner, { [id]: latest });
      }
      expect((await reopened.planLimits(owner)).plans).toEqual({});
    }),
  );
});

const overlap = fc.record({
  oldOk: fc.boolean(),
  freshOk: fc.boolean(),
  first: fc.constantFrom("old", "fresh"),
  change: fc.constantFrom("sign out", "switch", "refresh"),
  gap: fc.constantFrom(0, 1, 5 * 60_000),
});

it("a delayed success or failure belongs to the sign-in that requested it, even when both answers have the same timestamp", async () => {
  vi.stubGlobal("scheduler", scheduler);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const clock = vi.spyOn(Date, "now");
  using database = new DatabaseSync(":memory:");
  const state = nodeState("control", nodeSql(database));
  const control = new Control(state, env);
  const signIn = (key: string) => {
    state.storage.sql.exec(
      "INSERT INTO credentials (owner,provider,credential,updated_at) VALUES (?,?,?,?)",
      owner,
      provider,
      JSON.stringify({ type: "api_key", key }),
      Date.now(),
    );
  };
  vi.spyOn(control, "renewedSecret").mockImplementation(async () =>
    control.secret(owner, provider),
  );
  await fc.assert(
    fc.asyncProperty(overlap, async ({ oldOk, freshOk, first, change, gap }) => {
      clock.mockReturnValue(now);
      control.deleteCredential(owner, provider);
      state.storage.kv.delete(`planLimits:${owner}`);
      control.keepPlanLimits(owner, {
        [provider]: { at: now - 3_600_000, windows: [{ hours: 5, used: 0.3, resetsAt: now }] },
        anthropic: { at: now, windows: [{ hours: 5, used: 0.1, resetsAt: now + 1 }] },
      });
      signIn("first");
      const old = Promise.withResolvers<Response>();
      const fresh = Promise.withResolvers<Response>();
      const sent = Promise.withResolvers<void>();
      vi.stubGlobal("fetch", async (_input: RequestInfo, init: RequestInit) => {
        if (new Headers(init.headers).get("authorization") === "Bearer first") {
          sent.resolve();
          return old.promise;
        }
        return fresh.promise;
      });
      const reply = (ok: boolean, percent: number) =>
        ok
          ? Response.json({
              usage: { rolling: { percent, resetsAt: new Date(now + 3_600_000).toISOString() } },
            })
          : new Response("unavailable", { status: 503 });
      const before = control.planLimits(owner);
      await Promise.race([
        sent.promise,
        before.then(() => {
          throw new Error("An expired reading took the place of a refresh");
        }),
      ]);
      clock.mockReturnValue(now + gap);
      if (change === "refresh") {
        old.resolve(reply(oldOk, 25));
        const result = await before;
        expect(result.plans[provider]?.windows[0]?.used).toBe(oldOk ? 0.25 : undefined);
        expect(result.unread).toEqual(oldOk ? [] : [provider]);
        return;
      }
      control.deleteCredential(owner, provider);
      if (change === "switch") {
        signIn("second");
      }
      const after = control.planLimits(owner);
      if (first === "old") {
        old.resolve(reply(oldOk, 25));
        await before;
      }
      fresh.resolve(reply(freshOk, 70));
      await after;
      old.resolve(reply(oldOk, 25));
      expect((await before).plans["anthropic"]?.at).toBe(gap === 0 ? now : undefined);
      const latest = await control.planLimits(owner);
      expect(latest.unread).toEqual(change === "switch" && !freshOk ? [provider] : []);
      expect(latest.plans[provider]?.windows[0]?.used).toBe(
        change === "switch" && freshOk ? 0.7 : undefined,
      );
    }),
  );
});

it("asks Claude for the limits of single models while agents hear of the others, and keeps both", async () => {
  vi.stubGlobal("scheduler", scheduler);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  using database = new DatabaseSync(":memory:");
  const state = nodeState("control", nodeSql(database));
  const control = new Control(state, env);
  state.storage.sql.exec(
    "INSERT INTO credentials (owner,provider,credential,updated_at) VALUES (?,?,?,?)",
    owner,
    "anthropic",
    JSON.stringify({ type: "oauth", access: "a", refresh: "r", expires: now + 9e9 }),
    now,
  );
  vi.spyOn(control, "renewedSecret").mockResolvedValue("a");
  const resetsAt = now + 86_400_000;
  const week = (used: number) => ({ hours: 168, used, resetsAt });
  const fable = (used: number) => ({ ...week(used), models: "Fable" });
  const reply = Promise.withResolvers<Response>();
  const ask = vi.fn(() => reply.promise);
  vi.stubGlobal("fetch", ask);
  const kept = async () => (await control.planLimits(owner)).plans["anthropic"];

  control.keepPlanLimits(owner, { anthropic: { at: now, windows: [week(0.3)] } });
  expect(await kept()).toEqual({ at: now, windows: [week(0.3)] });
  expect(ask).toHaveBeenCalledOnce();
  control.keepPlanLimits(owner, { anthropic: { at: now + 1, windows: [week(0.31)] } });
  const resets_at = new Date(resetsAt).toISOString();
  reply.resolve(
    Response.json({
      seven_day: { utilization: 30, resets_at },
      limits: [
        {
          kind: "weekly_scoped",
          percent: 60,
          resets_at,
          scope: { model: { display_name: "Fable" } },
        },
      ],
    }),
  );
  await vi.waitFor(async () => {
    expect(await kept()).toEqual({ at: now + 1, windows: [week(0.31), fable(0.6)] });
  });
  clock.mockReturnValue(now + 2);
  control.keepPlanLimits(owner, { anthropic: { at: now + 2, windows: [week(0.32)] } });
  expect(await kept()).toEqual({ at: now + 2, windows: [week(0.32), fable(0.6)] });
  expect(ask).toHaveBeenCalledOnce();
});
