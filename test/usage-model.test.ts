import { expect, it } from "vite-plus/test";
import { costText, dayText, percentText } from "../web/figure-text.ts";
import {
  ACCOUNT,
  cachedShare,
  chargedBy,
  chargesOf,
  costBelow,
  NO_PROJECT,
  placesOf,
  pressed,
  sharesOf,
  tokensOf,
  totalOf,
} from "../web/usage-model.ts";

const usage = (cost: number, input: number, cacheRead = 0) => ({
  input,
  output: 1,
  cacheRead,
  cacheWrite: 0,
  cost,
});

it("adds rows up, the dearest first", () => {
  const rows = [
    { agentId: "a", ...usage(1, 100) },
    { agentId: "b", ...usage(3, 10, 30) },
    { agentId: "a", ...usage(1, 100) },
  ];
  const byAgent = sharesOf(rows, ({ agentId }) => agentId);
  expect(byAgent.map((row) => [row.key, row.cost, tokensOf(row)])).toEqual([
    ["b", 3, 41],
    ["a", 2, 202],
  ]);
  const tied = sharesOf(
    [
      { model: "antigravity/small", ...usage(0, 100) },
      { model: "antigravity/big", ...usage(0, 50_000) },
    ],
    ({ model }) => model,
  );
  expect(tied.map(({ key }) => key)).toEqual(["antigravity/big", "antigravity/small"]);
  expect(cachedShare(usage(3, 10, 30))).toBe(0.75);
  expect(cachedShare(usage(0, 0))).toBeUndefined();
});

it("writes figures for people", () => {
  expect([costText(0), costText(0.001), costText(1234.5)]).toEqual([
    "$0.00",
    "<$0.01",
    "$1,234.50",
  ]);
  expect([percentText(undefined), percentText(0.004), percentText(0.936)]).toEqual([
    "–",
    "<1%",
    "94%",
  ]);
  expect(dayText("2026-12-25")).toBe("Fri 25 Dec");
});

const agent = (id: string, usageCost: number, parentId?: string) => ({ id, usageCost, parentId });

it("adds up what the agents below one cost, once each", () => {
  const agents = [
    agent("top", 100),
    agent("child", 1, "top"),
    agent("grandchild", 2, "child"),
    agent("other", 40),
    agent("round", 4, "about"),
    agent("about", 8, "round"),
  ];
  expect(costBelow(agents, "top")).toBe(3);
  expect(costBelow(agents, "grandchild")).toBe(0);
  expect(costBelow(agents, "round")).toBe(8);
});

it("puts each agent with the one its owner started, and in its project or its starter's", () => {
  const app = { id: "p-app", name: "App" };
  const site = { id: "p-site", name: "Site" };
  const places = placesOf([
    { id: "top", project: app },
    { id: "child", parentId: "top" },
    { id: "grandchild", parentId: "child", project: site },
    { id: "loop", parentId: "loop" },
    { id: "alone" },
  ]);
  expect(["top", "child", "grandchild", "loop", "gone"].map(places.topOf)).toEqual([
    "top",
    "top",
    "top",
    "loop",
    "gone",
  ]);
  expect(places.projectOf({ agentId: "child" })).toBe("p-app");
  expect(places.projectOf({ agentId: "grandchild" })).toBe("p-site");
  expect(places.projectOf({ agentId: "alone" })).toBe(NO_PROJECT);
  expect(["p-site", NO_PROJECT, ACCOUNT, "p-gone"].map(places.projectName)).toEqual([
    "Site",
    "No project",
    "Account-wide",
    "p-gone",
  ]);
  expect(places.projectOf({})).toBe(ACCOUNT);
});

it("shows a pressed day, then the days to the next one pressed, then all", () => {
  const one = pressed(undefined, "2026-12-24");
  expect(one).toEqual({ from: "2026-12-24", to: "2026-12-24" });
  expect(pressed(one, "2026-12-24")).toBeUndefined();
  const span = pressed(one, "2026-12-20");
  expect(span).toEqual({ from: "2026-12-20", to: "2026-12-24" });
  expect(pressed(span, "2026-12-22")).toBeUndefined();
});

it("lists what is billed by service, without the fixed plans", () => {
  const charges = chargesOf({
    month: "2026-12",
    months: ["2026-12"],
    days: ["2026-12-26"],
    cloudflare: {
      plan: 5,
      rows: [
        { day: "2026-12-26", product: "sandboxes", agentId: "a", cost: 0.5 },
        { day: "2026-12-26", product: "workers", cost: 0.1 },
      ],
    },
    github: {
      rows: [
        { day: "2026-12-26", product: "Actions", agentId: "a", cost: 0, minutes: 12, worth: 0.07 },
      ],
    },
    keys: [{ day: "2026-12-26", model: "openrouter/x/big-1", agentId: "b", cost: 2 }],
    plans: [{ provider: "anthropic", monthly: 200 }],
  });
  expect(chargedBy(charges, ({ service }) => service)).toEqual([
    { key: "openrouter", cost: 2, minutes: 0 },
    { key: "cloudflare", cost: 0.6, minutes: 0 },
    { key: "github", cost: 0, minutes: 12 },
  ]);
  expect(chargedBy(charges, ({ agentId = "" }) => agentId)).toEqual([
    { key: "b", cost: 2, minutes: 0 },
    { key: "a", cost: 0.5, minutes: 12 },
    { key: "", cost: 0.1, minutes: 0 },
  ]);
  expect(totalOf(charges).cost).toBeCloseTo(2.6);
});
