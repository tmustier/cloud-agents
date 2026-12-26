import { expect, it } from "vite-plus/test";
import { costText, dayText, percentText } from "../web/figure-text.ts";
import { cachedShare, costBelow, sharesOf, tokensOf } from "../web/usage-model.ts";

const usage = (cost: number, input: number, cacheRead = 0) => ({
  input,
  output: 1,
  cacheRead,
  cacheWrite: 0,
  cost,
});

it("adds rows up, the largest first by what is shown", () => {
  const rows = [
    { agentId: "a", ...usage(1, 100) },
    { agentId: "b", ...usage(3, 10, 30) },
    { agentId: "a", ...usage(1, 100) },
  ];
  const byAgent = sharesOf(rows, ({ agentId }) => agentId, "cost");
  expect(byAgent.map(({ key, cost }) => [key, cost])).toEqual([
    ["b", 3],
    ["a", 2],
  ]);
  const byTokens = sharesOf(rows, ({ agentId }) => agentId, "tokens");
  expect(byTokens.map((row) => [row.key, tokensOf(row)])).toEqual([
    ["a", 202],
    ["b", 41],
  ]);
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
