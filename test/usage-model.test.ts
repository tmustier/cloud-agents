import { expect, it } from "vite-plus/test";
import { costText, dayText, percentText } from "../web/figure-text.ts";
import {
  ACCOUNT,
  cachedShare,
  chargedBy,
  chargesOf,
  costBelow,
  isReadOnce,
  NO_PROJECT,
  placesOf,
  pressed,
  sharesOf,
  tokensOf,
  totalOf,
  usageWithoutAgents,
  withoutAgents,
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
    "Agents in no project",
    "Account-wide",
    "Unknown project",
  ]);
  expect(places.projectOf({})).toBe(ACCOUNT);
});

it("counts an agent for the project whose repository it works in, when another agent started it", () => {
  const trip = { id: "p-trip", name: "Trip" };
  const app = { id: "p-app", name: "App", repo: "ada/app" };
  const places = placesOf(
    [
      { id: "top", project: trip, repo: "Ada/App" },
      { id: "lead", parentId: "top", project: trip, repo: "Ada/App" },
      { id: "helper", parentId: "lead", project: trip },
      { id: "guide", parentId: "top", project: trip },
      { id: "elsewhere", parentId: "top", project: trip, repo: "ada/other" },
    ],
    [trip, app],
  );
  const payers = ["top", "lead", "helper", "guide", "elsewhere"].map((agentId) =>
    places.projectOf({ agentId }),
  );
  expect(payers).toEqual(["p-trip", "p-app", "p-app", "p-trip", "p-trip"]);
});

it("counts what no agent had for its project, or by its own name while it has none", () => {
  const places = placesOf(
    [],
    [{ id: "p-app", name: "App" }],
    [
      { source: "worker:app-view", project: "p-app", isChosen: false },
      { source: "worker:kb", isChosen: false },
      { source: "job:nightly", isChosen: false },
    ],
  );
  const keys = ["worker:app-view", "worker:kb", "job:nightly"].map((source) =>
    places.projectOf({ source }),
  );
  expect(keys).toEqual(["p-app", "worker:kb", "jobs"]);
  expect(keys.map(places.projectName)).toEqual(["App", "kb", "Scheduled jobs"]);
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
    sailbox: { rows: [{ day: "2026-12-26", agentId: "b", cost: 0.2 }] },
    e2b: [{ day: "2026-12-26", agentId: "a", cost: 1 }],
    keys: [{ day: "2026-12-26", model: "openrouter/x/big-1", agentId: "b", cost: 2 }],
  });
  expect(chargedBy(charges, ({ service }) => service)).toEqual([
    { key: "openrouter", cost: 2, minutes: 0 },
    { key: "e2b", cost: 1, minutes: 0 },
    { key: "cloudflare", cost: 0.6, minutes: 0 },
    { key: "sailbox", cost: 0.2, minutes: 0 },
    { key: "github", cost: 0, minutes: 12 },
  ]);
  expect(chargedBy(charges, ({ agentId = "" }) => agentId)).toEqual([
    { key: "b", cost: 2.2, minutes: 0 },
    { key: "a", cost: 1.5, minutes: 12 },
    { key: "", cost: 0.1, minutes: 0 },
  ]);
  expect(totalOf(charges).cost).toBeCloseTo(3.8);
});

it("keeps every total of the bills without the agents behind them", () => {
  const bills = {
    month: "2026-12",
    months: ["2026-12"],
    days: ["2026-12-01", "2026-12-02"],
    cloudflare: {
      plan: 5,
      readAt: 1,
      rows: [
        { day: "2026-12-01", product: "sandboxes" as const, agentId: "a", cost: 1 },
        { day: "2026-12-01", product: "sandboxes" as const, agentId: "b", cost: 2 },
        { day: "2026-12-02", product: "sandboxes" as const, agentId: "a", cost: 4 },
        { day: "2026-12-02", product: "jobs" as const, job: "nightly", cost: 8 },
      ],
    },
    github: {
      readAt: 1,
      included: 18,
      rows: [
        { day: "2026-12-01", product: "Actions", agentId: "a", cost: 0, minutes: 3, worth: 0.25 },
        { day: "2026-12-01", product: "Actions", cost: 0, minutes: 5, worth: 0.5 },
      ],
    },
    sailbox: {
      rows: [
        { day: "2026-12-01", agentId: "a", cost: 1 },
        { day: "2026-12-01", agentId: "b", cost: 3 },
      ],
    },
    e2b: [
      { day: "2026-12-01", agentId: "a", cost: 2 },
      { day: "2026-12-01", agentId: "b", cost: 3 },
    ],
    keys: [
      { day: "2026-12-01", model: "openrouter/x", agentId: "a", cost: 1 },
      { day: "2026-12-01", model: "openrouter/x", agentId: "b", cost: 1 },
    ],
    plans: [{ provider: "github", monthly: 4 }],
  };
  const kept = withoutAgents(bills);
  expect(kept.cloudflare?.rows).toHaveLength(3);
  expect(kept.github?.rows).toEqual([
    { day: "2026-12-01", product: "Actions", cost: 0, minutes: 8, worth: 0.75 },
  ]);
  expect(kept.sailbox?.rows).toEqual([{ day: "2026-12-01", agentId: "", cost: 4 }]);
  expect(kept.e2b).toEqual([{ day: "2026-12-01", agentId: "", cost: 5 }]);
  expect(kept.keys).toHaveLength(1);
  expect(JSON.stringify(kept)).not.toMatch(/"a"|"b"|nightly/);
  const totals = (of: typeof kept) =>
    chargedBy(chargesOf(of), ({ day, service, part }) => `${day} ${service} ${part}`);
  expect(totals(kept)).toEqual(totals(bills));
  expect(kept).toMatchObject({ month: "2026-12", plans: bills.plans, cloudflare: { plan: 5 } });
});

it("keeps what was used by day and model, without which agent used it", () => {
  const day = "2026-12-30";
  const report = {
    since: 1,
    days: [day],
    rows: [
      { day, model: "anthropic/opus", agentId: "secret-a", ...usage(1, 100, 5) },
      { day, model: "anthropic/opus", agentId: "secret-b", ...usage(2, 10) },
      { day, model: "openai-codex/astra", agentId: "secret-a", ...usage(4, 1) },
    ],
    byKey: ["openai-codex"],
    projects: [{ id: "p", name: "secret" }],
  };
  const kept = usageWithoutAgents(report);
  expect(kept.rows).toHaveLength(2);
  expect(JSON.stringify(kept)).not.toContain("secret");
  const byModel = ({ rows }: typeof kept) => sharesOf(rows, ({ model }) => model);
  expect(byModel(kept)).toEqual(byModel(report));
  expect(kept).toMatchObject({ since: 1, days: [day], byKey: ["openai-codex"] });
});

it("tells bills that no service was read for yet from those that are only old", () => {
  const bills = { month: "2026-12", months: [], days: [], keys: [], plans: [] };
  expect(isReadOnce(bills)).toBe(true);
  expect(isReadOnce({ ...bills, cloudflare: { plan: 5, rows: [] } })).toBe(false);
  expect(isReadOnce({ ...bills, cloudflare: { plan: 5, rows: [], readAt: 1 } })).toBe(true);
  expect(
    isReadOnce({ ...bills, cloudflare: { plan: 5, rows: [], readAt: 1 }, github: { rows: [] } }),
  ).toBe(false);
});
