import { expect, it } from "vite-plus/test";
import { refusalOf } from "../src/chatgpt-limits.ts";
import { usageIn } from "../src/chatgpt-usage.ts";
import { creditsIn } from "../src/grok-usage.ts";
import { goUsageIn } from "../src/opencode-usage.ts";
import { agyLimits, limitsIn, limitsLeft, plansLine } from "../src/plan-limits.ts";
import { membershipIn } from "../src/radius-usage.ts";
import { fc } from "./property.ts";

const now = Date.UTC(2028, 1, 29, 12);
const basisPoints = fc.oneof(
  fc.integer({ min: -1000, max: 12_000 }),
  fc.constantFrom(-1, 0, 1, 9999, 10_000, 10_001),
);
const seconds = fc.integer({ min: 1, max: 5 * 3600 });

it("a provider's remaining allowance runs from empty to full, not below zero or past full", async () => {
  await fc.assert(
    fc.property(basisPoints, seconds, fc.boolean(), (amount, after, relative) => {
      const percent = amount / 100;
      const resetsAt = now + after * 1000;
      const end = new Date(resetsAt).toISOString();
      const start = new Date(resetsAt - 5 * 3_600_000).toISOString();
      const gemini = { id: "gemini-5h", remaining_fraction: 1 - amount / 10_000, reset_time: end };
      const providers = {
        anthropic: limitsIn(
          "anthropic",
          {
            "anthropic-ratelimit-unified-5h-utilization": String(amount / 10_000),
            "anthropic-ratelimit-unified-5h-reset": String(resetsAt / 1000),
          },
          now,
        ),
        codex: limitsIn(
          "openai-codex",
          {
            "x-codex-primary-used-percent": String(percent),
            "x-codex-primary-window-minutes": "300",
            ...(relative
              ? { "x-codex-primary-reset-after-seconds": String(after) }
              : { "x-codex-primary-reset-at": String(resetsAt / 1000) }),
          },
          now,
        ),
        chatgpt: usageIn(
          {
            rate_limit: {
              primary_window: {
                used_percent: percent,
                reset_at: resetsAt / 1000,
                limit_window_seconds: 18_000,
              },
            },
          },
          now,
        ),
        gemini: agyLimits(
          JSON.stringify({ command: { data: { groups: [{ buckets: [gemini] }] } } }),
          now,
        ),
        grok: creditsIn(
          {
            config: {
              currentPeriod: { start, end },
              ...(relative
                ? { creditUsagePercent: percent }
                : { monthlyLimit: { val: 10_000 }, used: { val: amount } }),
            },
          },
          now,
        ),
        opencode: goUsageIn({ usage: { rolling: { percent, resetsAt: end } } }, now),
        radius: membershipIn(
          {
            membership: { current_period_start: start, current_period_end: end },
            seats: [
              { principal_id: "ben", allowance: 1, used: 1 },
              { principal_id: "ada", allowance: 100, used: percent },
            ],
          },
          "ada",
          now,
        ),
      };
      const remaining = amount < 0 ? 10_000 : amount > 10_000 ? 0 : 10_000 - amount;
      for (const [provider, plan] of Object.entries(providers)) {
        const [window] = plan?.windows ?? [];
        if (plan === undefined || window === undefined) {
          throw new Error(`No window from ${provider}`);
        }
        expect(plan.at).toBe(now);
        expect(plan.windows).toHaveLength(1);
        expect(window).toMatchObject({ hours: 5, resetsAt });
        expect(window.used, provider).toBeCloseTo(1 - remaining / 10_000, 10);
        expect(limitsLeft(plan, resetsAt - 1)).toEqual(plan);
        expect(limitsLeft(plan, resetsAt)).toBeUndefined();
        const line = plansLine({ [provider]: plan });
        const shown = Number(/(-?\d+)%/.exec(line)?.[1]);
        expect(shown).toBeGreaterThanOrEqual(0);
        expect(shown).toBeLessThanOrEqual(100);
        expect(Math.abs(shown * 100 - remaining)).toBeLessThanOrEqual(50);
        if (provider === "radius") {
          expect(line).toContain(`$${(remaining / 100).toFixed(2)} of $100`);
        }
      }
    }),
  );
});

it("one malformed window cannot invalidate a good one or leave the agent with an unprintable date", async () => {
  await fc.assert(
    fc.property(
      seconds,
      fc.constantFrom("too late", "no duration", "negative duration", "bad number"),
      (after, problem) => {
        const ok = {
          used_percent: 37,
          reset_at: now / 1000 + after,
          limit_window_seconds: 604_800,
        };
        const bad = {
          used_percent: problem === "bad number" ? "3bad" : 25,
          reset_at: problem === "too late" ? Number.MAX_VALUE : ok.reset_at,
          limit_window_seconds:
            problem === "no duration" ? 0 : problem === "negative duration" ? -60 : 18_000,
        };
        const asked = usageIn({ rate_limit: { primary_window: bad, secondary_window: ok } }, now);
        const heard = limitsIn(
          "openai-codex",
          {
            "x-codex-primary-used-percent": String(bad.used_percent),
            "x-codex-primary-window-minutes": String(bad.limit_window_seconds / 60),
            "x-codex-primary-reset-at": String(bad.reset_at),
            "x-codex-secondary-used-percent": String(ok.used_percent),
            "x-codex-secondary-window-minutes": String(ok.limit_window_seconds / 60),
            "x-codex-secondary-reset-at": String(ok.reset_at),
          },
          now,
        );
        const expected = {
          at: now,
          windows: [{ hours: 168, used: 0.37, resetsAt: now + after * 1000 }],
        };
        expect(asked).toEqual(expected);
        expect(heard).toEqual(expected);
        const kept = {
          at: now,
          windows: [...expected.windows, { hours: 5, used: 0.2, resetsAt: 1e20 }],
        };
        expect(limitsLeft(kept, now)).toEqual(expected);
      },
    ),
  );
});

it("an exhausted plan can retry on the first whole second covering reset; a missing model cannot", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: -1000, max: 7 * 86_400 }),
      fc.nat(999),
      (secondsToGo, elapsed) => {
        const at = now + elapsed;
        const error = (type: string) =>
          JSON.stringify({ error: { type, resets_at: now / 1000 + secondsToGo } });
        const { retryAfter } = refusalOf(error("usage_limit_reached"), at);
        expect(retryAfter).toBe(Math.max(0, secondsToGo));
        const unavailable = refusalOf(error("usage_not_included"), at);
        expect(unavailable.retryAfter).toBeUndefined();
        expect(unavailable.why).not.toMatch(/rate limited/i);
      },
    ),
  );
});

it("a provider's non-text date or bucket id cannot manufacture a plan or break the other providers", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.constantFrom(null, 0, false, { toString: 0 }),
        fc.array(fc.string()),
        fc.dictionary(fc.string(), fc.nat()),
      ),
      (bad) => {
        const end = new Date(now + 3_600_000).toISOString();
        expect(creditsIn({ config: { currentPeriod: { start: bad, end } } }, now)).toBeUndefined();
        expect(
          goUsageIn({ usage: { rolling: { percent: 1, resetsAt: bad } } }, now),
        ).toBeUndefined();
        expect(
          membershipIn(
            {
              membership: { current_period_start: bad, current_period_end: end },
              seats: [{ principal_id: "ada", used: 2, allowance: 10 }],
            },
            "ada",
            now,
          ),
        ).toBeUndefined();
        const buckets = [{ id: bad, remaining_fraction: 1, reset_time: end }];
        expect(
          agyLimits(JSON.stringify({ command: { data: { groups: [{ buckets }] } } }), now),
        ).toBeUndefined();
      },
    ),
  );
});
