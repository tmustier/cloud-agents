import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vite-plus/test";
import { usageIn } from "../src/chatgpt-usage.ts";
import { claudeUsageIn } from "../src/claude-usage.ts";
import { creditsIn } from "../src/grok-usage.ts";
import { goUsageIn } from "../src/opencode-usage.ts";
import { membershipIn } from "../src/radius-usage.ts";
import {
  agyLimits,
  countsModel,
  limitsIn,
  limitsLeft,
  plansLine,
  providerWithHeaders,
  windowsOf,
} from "../src/plan-limits.ts";

it("reads the limits a subscription's answers carry, and nothing from others", () => {
  const headers = {
    "anthropic-ratelimit-unified-status": "allowed",
    "anthropic-ratelimit-unified-5h-utilization": "0.42",
    "anthropic-ratelimit-unified-5h-reset": "1798300800",
    "anthropic-ratelimit-unified-7d-utilization": "0.07",
    "anthropic-ratelimit-unified-7d-reset": "1798700000",
  };
  expect(limitsIn("anthropic", headers, 5)).toEqual({
    at: 5,
    windows: [
      { hours: 5, used: 0.42, resetsAt: 1_798_300_800_000 },
      { hours: 168, used: 0.07, resetsAt: 1_798_700_000_000 },
    ],
  });
  const { "anthropic-ratelimit-unified-5h-reset": _reset, ...weekly } = headers;
  expect(limitsIn("anthropic", weekly, 5)?.windows.map(({ hours }) => hours)).toEqual([168]);
  expect(
    limitsIn("anthropic", { "anthropic-ratelimit-requests-remaining": "50" }, 5),
  ).toBeUndefined();
});

it("reads the weekly limit Claude has for one model beside the plan's own", () => {
  const resets_at = "2027-01-05T03:00:00Z";
  const resetsAt = Date.parse(resets_at);
  const scoped = (more: {
    percent_precise?: number;
    resets_at?: null;
    scope?: { model: { display_name: string }; surface: string };
  }) => ({
    kind: "weekly_scoped",
    percent: 62,
    resets_at,
    scope: { model: { display_name: "Fable" } },
    ...more,
  });
  const answer = {
    five_hour: null,
    seven_day: { utilization: 36, resets_at },
    limits: [
      { kind: "weekly_all", percent: 36, resets_at, scope: null },
      scoped({ percent_precise: 62.5 }),
      scoped({ scope: { model: { display_name: "Fable" }, surface: "cowork" } }),
      scoped({ resets_at: null }),
    ],
  };
  const read = claudeUsageIn(answer, 5);
  const week = { hours: 168, used: 0.36, resetsAt };
  const fable = { hours: 168, used: 0.625, resetsAt, models: "Fable" };
  expect(read).toEqual({ at: 5, windows: [week, fable] });
  expect(limitsLeft(read, 6)).toEqual(read);
  expect(plansLine({ anthropic: { at: 0, windows: [fable] } })).toContain("38% of 168 h for Fable");
  expect(claudeUsageIn({ ...answer, limits: null }, 5)?.windows).toEqual([week]);
  expect(claudeUsageIn({}, 5)).toBeUndefined();
  expect(countsModel(fable, "anthropic/claude-fable-5-2")).toBe(true);
  expect(countsModel(fable, "anthropic/claude-opus-5-6")).toBe(false);
  expect(countsModel(week, "anthropic/claude-opus-5-6")).toBe(true);
});

it("says nothing of a window that has ended", () => {
  const five = { hours: 5, used: 0.9, resetsAt: 100 };
  const week = { hours: 168, used: 0.2, resetsAt: 900 };
  expect(limitsLeft({ at: 1, windows: [five, week] }, 99)?.windows).toEqual([five, week]);
  expect(limitsLeft({ at: 1, windows: [five, week] }, 100)).toEqual({ at: 1, windows: [week] });
  expect(limitsLeft({ at: 1, windows: [five, week] }, 900)).toBeUndefined();
  expect(limitsLeft(undefined, 1)).toBeUndefined();
});

it("still tells whoever else listens to answers", async () => {
  const faux = fauxProvider();
  faux.setResponses([fauxAssistantMessage("hello")]);
  const models = createModels();
  const tell = vi.fn<() => void>();
  models.setProvider(providerWithHeaders(faux.provider, tell));
  const heard = vi.fn<() => void>();
  const answer = await models
    .streamSimple(
      faux.getModel(),
      { messages: [{ role: "user", content: "hi", timestamp: 1 }] },
      { onResponse: heard },
    )
    .result();
  expect(answer.stopReason).toBe("stop");
  expect(heard).toHaveBeenCalledOnce();
  expect(tell).toHaveBeenCalledOnce();
});

it("reads what ChatGPT's answers say of its plan, which may have one window", () => {
  const headers = {
    "x-codex-plan-type": "pro",
    "x-codex-primary-used-percent": "38",
    "x-codex-primary-window-minutes": "300",
    "x-codex-primary-reset-at": "1798300800",
    "x-codex-secondary-used-percent": "12.5",
    "x-codex-secondary-window-minutes": "10080",
    "x-codex-secondary-reset-after-seconds": "60",
  };
  expect(limitsIn("openai-codex", headers, 5)).toEqual({
    at: 5,
    windows: [
      { hours: 5, used: 0.38, resetsAt: 1_798_300_800_000 },
      { hours: 168, used: 0.125, resetsAt: 60_005 },
    ],
  });
  const weekly = { ...headers, "x-codex-secondary-window-minutes": "0" };
  expect(limitsIn("openai-codex", weekly, 5)?.windows).toHaveLength(1);
  expect(limitsIn("openrouter", headers, 5)).toBeUndefined();
});

const bucket = (id: string, left: number, reset?: string) => ({
  id,
  remaining_fraction: left,
  ...(reset !== undefined && { reset_time: reset }),
});

it("reads what the Antigravity CLI prints of its Gemini models and of Claude", () => {
  const printed = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            buckets: [
              bucket("gemini-weekly", 0.25, "2026-12-30T12:12:50Z"),
              bucket("gemini-5h", 1),
            ],
          },
          { buckets: [bucket("3p-weekly", 0.1, "2026-12-31T00:00:00Z"), bucket("3p-5h", 1)] },
        ],
      },
    },
  };
  const limits = agyLimits(JSON.stringify(printed), 0);
  const ofGemini = [
    { hours: 5, used: 0, resetsAt: 5 * 3_600_000 },
    { hours: 168, used: 0.75, resetsAt: Date.parse("2026-12-30T12:12:50Z") },
  ];
  const claude = { models: "Claude", isApart: true };
  const ofClaude = [
    { hours: 5, ...claude, used: 0, resetsAt: 5 * 3_600_000 },
    { hours: 168, ...claude, used: 0.9, resetsAt: Date.parse("2026-12-31T00:00:00Z") },
  ];
  expect(limits).toEqual({ at: 0, windows: [...ofGemini, ...ofClaude] });
  const found = limits ?? { at: 0, windows: [] };
  expect(windowsOf(found, "antigravity/gemini-4-neon")).toEqual(ofGemini);
  expect(windowsOf(found, "antigravity/claude-opus-5-5")).toEqual(ofClaude);
  expect(agyLimits("Quota info unavailable", 0)).toBeUndefined();
  expect(agyLimits("{}", 0)).toBeUndefined();
});

it("tells an agent what is left of each subscription, or nothing", () => {
  const windows = [{ hours: 168, used: 0.77, resetsAt: Date.parse("2026-12-30T12:12:50Z") }];
  const at = Date.parse("2026-12-28T13:24:31Z");
  expect(plansLine({ antigravity: { at, windows } })).toBe(
    "Left of your owner's subscriptions: antigravity 23% of 168 h until 2026-12-30T12:12Z (as of 2026-12-28T13:24Z)",
  );
  const dollars = { used: 9.7, of: 42 };
  expect(plansLine({ radius: { at, windows: windows.map((one) => ({ ...one, dollars })) } })).toBe(
    "Left of your owner's subscriptions: radius $32.30 of $42, 23% of 168 h until 2026-12-30T12:12Z (as of 2026-12-28T13:24Z)",
  );
  expect(plansLine({})).toBe("");
});

it("reads what ChatGPT says of its plan when asked", () => {
  const window = {
    used_percent: 38,
    limit_window_seconds: 604_800,
    reset_after_seconds: 9,
    reset_at: 1_798_700_000,
  };
  expect(
    usageIn(
      { plan_type: "pro", rate_limit: { primary_window: window, secondary_window: null } },
      5,
    ),
  ).toEqual({
    at: 5,
    windows: [{ hours: 168, used: 0.38, resetsAt: 1_798_700_000_000 }],
  });
  expect(usageIn({ plan_type: "free", rate_limit: null }, 5)).toEqual({ at: 5, windows: [] });
  expect(usageIn({ plan_type: "pro" }, 5)).toBeUndefined();
  expect(usageIn("no", 5)).toBeUndefined();
});

it("reads the credits of a Grok subscription, whose zero xAI leaves out", () => {
  const start = "2026-12-28T18:42:45.537749+00:00";
  const end = "2027-01-04T18:42:45.537749+00:00";
  const resetsAt = Date.parse(end);
  const currentPeriod = { type: "USAGE_PERIOD_TYPE_WEEKLY", start, end };
  expect(creditsIn({ config: { creditUsagePercent: 12.5, currentPeriod } }, 5)).toEqual({
    at: 5,
    windows: [{ hours: 168, used: 0.125, resetsAt }],
  });
  expect(creditsIn({ config: { currentPeriod } }, 5)?.windows).toEqual([
    { hours: 168, used: 0, resetsAt },
  ]);
  const monthly = {
    monthlyLimit: { val: 2000 },
    used: { val: 500 },
    billingPeriodStart: "2026-12-01T00:00:00Z",
    billingPeriodEnd: "2027-01-01T00:00:00Z",
  };
  expect(creditsIn({ config: monthly }, 5)?.windows).toEqual([
    { hours: 744, used: 0.25, resetsAt: Date.parse("2027-01-01T00:00:00Z") },
  ]);
  expect(creditsIn({ config: { creditUsagePercent: 3 } }, 5)).toBeUndefined();
  expect(creditsIn({ config: null }, 5)).toBeUndefined();
});

it("reads the three windows of an OpenCode Go subscription", () => {
  const resetsAt = "2026-12-30T17:00:00.000Z";
  const meter = (percent: number) => ({ status: "ok", percent, resetsAt });
  const at = Date.parse(resetsAt);
  expect(
    goUsageIn({ usage: { rolling: meter(42), weekly: meter(18), monthly: meter(100) } }, 5),
  ).toEqual({
    at: 5,
    windows: [
      { hours: 5, used: 0.42, resetsAt: at },
      { hours: 168, used: 0.18, resetsAt: at },
      { hours: 720, used: 1, resetsAt: at },
    ],
  });
  expect(goUsageIn({ usage: {} }, 5)).toBeUndefined();
  expect(goUsageIn({ type: "error" }, 5)).toBeUndefined();
});

it("reads the owner's seat in a Radius membership", () => {
  const seat = { principal_id: "me", tier: "tier_2", allowance: 42, used: 10.5 };
  const answer = {
    ok: true,
    tiers: [
      { id: "tier_1", label: "Light" },
      { id: "tier_2", label: "Pro" },
    ],
    membership: {
      status: "active",
      current_period_start: "2026-12-10T09:00:00Z",
      current_period_end: "2027-01-10T09:00:00Z",
    },
    seats: [{ ...seat, principal_id: "other", used: 42 }, seat],
  };
  const resetsAt = Date.parse("2027-01-10T09:00:00Z");
  expect(membershipIn(answer, "me", 5)).toEqual({
    at: 5,
    plan: "Pro",
    windows: [{ hours: 744, used: 0.25, resetsAt, dollars: { used: 10.5, of: 42 } }],
  });
  expect(limitsLeft(membershipIn(answer, "me", 5), 6)?.plan).toBe("Pro");
  expect(membershipIn(answer, "nobody", 5)).toEqual({ at: 5, windows: [] });
  expect(membershipIn({ ...answer, membership: null, seats: [] }, "me", 5)?.windows).toEqual([]);
  expect(membershipIn({ ok: false }, "me", 5)).toBeUndefined();
});
