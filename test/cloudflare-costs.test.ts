import { USUAL_ALERTS } from "../src/cost-settings";
import type { JsonObject } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import {
  answerRows,
  CloudflareLedger,
  datasetQuery,
  investigationTask,
  jumpOf,
} from "../src/cloudflare-costs.ts";
import type { AnalyticsQuery } from "../src/cloudflare-costs.ts";
import { nodeSql } from "./node-sql.ts";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const GIB = 2 ** 30;

function ledger() {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
  sql.exec("INSERT INTO agents VALUES ('a1', 'ada'), ('a2', 'ada'), ('e1', 'eve')");
  return new CloudflareLedger(sql);
}

const AGENTS = new Set(["a1", "a2", "e1"]);

/** Cloudflare, answering each dataset with `rows[field]`, and recording what it was asked. */
function cloudflare(rows: Record<string, Array<JsonObject>>, failing = new Set<string>()) {
  const asked: Array<AnalyticsQuery> = [];
  const ask = async (query: AnalyticsQuery): Promise<JsonObject> => {
    asked.push(query);
    const field = /accountTag: \$account \}\) \{ (\w+)\(/.exec(query.query)?.[1] ?? "";
    if (failing.has(field)) {
      return { data: null, errors: [{ message: `no ${field} for you` }] };
    }
    return { data: { viewer: { accounts: [{ [field]: rows[field] ?? [] }] } }, errors: null };
  };
  return { ask, asked };
}

const container = (date: string, instanceId: string, hours: number, cpu: number) => ({
  dimensions: { date, instanceId },
  sum: {
    cpuTimeSec: cpu,
    allocatedMemory: hours * 3600 * 6 * GIB,
    allocatedDisk: hours * 3600 * 12e9,
    txBytes: 0,
  },
});

/** Past what the plan includes of containers' memory and disk, Durable Objects' time and Workers' requests. */
const spentAllowance = {
  containersUsageAdaptiveGroups: [container("2026-12-01", "o-other", 1000, 375 * 60)],
  durableObjectsPeriodicGroups: [
    { dimensions: { date: "2026-12-01", name: "x", objectId: "o-x" }, sum: { duration: 400_000 } },
  ],
  workersInvocationsAdaptive: [{ dimensions: { date: "2026-12-01" }, sum: { requests: 10e6 } }],
};

const NO_BUILDS = new Map<string, Map<string, number>>();

it("bills each day's containers and objects to the owner's agent, the job or the account", async () => {
  const book = ledger();
  const { ask } = cloudflare({
    containersUsageAdaptiveGroups: [
      ...spentAllowance.containersUsageAdaptiveGroups,
      container("2026-12-25", "o-a1", 1, 600),
      container("2026-12-25", "o-e1", 1, 0),
      container("2026-12-26", "o-job", 2, 0),
      container("2026-12-26", "o-unknown", 1, 0),
    ],
    durableObjectsPeriodicGroups: [
      ...spentAllowance.durableObjectsPeriodicGroups,
      {
        dimensions: { date: "2026-12-25", name: "a1", objectId: "o-a1" },
        sum: { duration: 80_000 },
      },
      {
        dimensions: { date: "2026-12-25", name: "e1", objectId: "o-e1" },
        sum: { duration: 40_000 },
      },
      {
        dimensions: { date: "2026-12-26", name: "ada:nightly", objectId: "o-job" },
        sum: { duration: 0 },
      },
    ],
    workersInvocationsAdaptive: [
      ...spentAllowance.workersInvocationsAdaptive,
      { dimensions: { date: "2026-12-25", eventType: "fetch" }, sum: { requests: 2e6 } },
      { dimensions: { date: "2026-12-25", eventType: "tail" }, sum: { requests: 9e6 } },
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  const bill = book.bill("ada", "2026-12", NO_BUILDS);
  const hour = 3600 * 6 * 0.0000025 + 3600 * 12 * 0.00000007;
  const rows = bill.rows
    .filter(({ day }) => day !== "2026-12-01")
    .map((row) => ({ ...row, cost: Number(row.cost.toFixed(6)) }));
  expect(rows).toEqual(
    expect.arrayContaining([
      {
        day: "2026-12-25",
        product: "sandboxes",
        agentId: "a1",
        cost: Number((hour + 600 * 0.00002).toFixed(6)),
      },
      {
        day: "2026-12-25",
        product: "sandboxes",
        source: "members",
        cost: Number(hour.toFixed(6)),
      },
      {
        day: "2026-12-26",
        product: "jobs",
        source: "job:nightly",
        cost: Number((2 * hour).toFixed(6)),
      },
      { day: "2026-12-26", product: "containers", cost: Number(hour.toFixed(6)) },
      { day: "2026-12-25", product: "durableObjects", agentId: "a1", cost: 1 },
      { day: "2026-12-25", product: "durableObjects", source: "members", cost: 0.5 },
      { day: "2026-12-25", product: "workers", cost: 0.6 },
    ]),
  );
  expect(rows).toHaveLength(7);
  expect(bill.plan).toBe(5);
  expect(bill.readAt).toBe(NOW);
  expect(bill.problem).toBeUndefined();
  const spent = book.spentByAgent(() => NO_BUILDS);
  expect(spent.get("a1")).toBeCloseTo(hour + 600 * 0.00002 + 1);
  expect(spent.get("a2")).toBeUndefined();
});

it("bills only what goes past the plan's allowance, on the day it does, and a level by its average", async () => {
  const book = ledger();
  const { ask } = cloudflare({
    durableObjectsPeriodicGroups: [
      { dimensions: { date: "2026-12-01", name: "a1" }, sum: { duration: 300_000 } },
      { dimensions: { date: "2026-12-20", name: "a1" }, sum: { duration: 300_000 } },
      { dimensions: { date: "2026-11-30", name: "a1" }, sum: { duration: 900_000 } },
    ],
    r2StorageAdaptiveGroups: [
      { dimensions: { date: "2026-11-29", bucketName: "files" }, max: { payloadSize: 610e9 } },
      { dimensions: { date: "2026-12-26", bucketName: "files" }, max: { payloadSize: 31e9 } },
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  expect(book.months()).toEqual({ months: ["2026-11", "2026-12"], since: "2026-11-29" });
  // 600,000 GB-s less 400,000 included; R2 held 31 GB on one of 26 days: an average of 1.19 GB, under its 10.
  const december = book.bill("ada", "2026-12", NO_BUILDS).rows;
  expect(december).toHaveLength(1);
  expect(december[0]).toMatchObject({ day: "2026-12-20", agentId: "a1" });
  expect(december[0]?.cost).toBeCloseTo(200_000 * 0.0000125);
  // 610 GB on one of 29 days is 21.03 GB on average, 11.03 past the allowance, for 29 of the month's 30 days.
  const november = book.bill("ada", "2026-11", NO_BUILDS).rows;
  expect(november.find(({ product }) => product === "r2")?.cost).toBeCloseTo(
    (610 / 29 - 10) * 0.015 * (29 / 30),
  );
});

const built = (date: string, buildMinutes: number) => ({
  dimensions: { date },
  sum: { buildMinutes },
});

it("gives build minutes to the agents whose pushes were built, never more than Cloudflare counted", async () => {
  const book = ledger();
  const { ask } = cloudflare({
    workersBuildsBuildMinutesAdaptiveGroups: [
      built("2026-12-01", 6000),
      built("2026-12-24", 100),
      built("2026-12-25", 10),
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  const builds = new Map([
    [
      "2026-12-24",
      new Map([
        ["a1", 40],
        ["e1", 10],
      ]),
    ],
    [
      "2026-12-25",
      new Map([
        ["a1", 30],
        ["a2", 10],
      ]),
    ],
  ]);
  const costs = (day: string) =>
    book
      .bill("ada", "2026-12", builds)
      .rows.filter((row) => row.day === day)
      .map(({ agentId, source, cost }) => [agentId ?? source, Number(cost.toFixed(4))]);
  expect(costs("2026-12-24")).toEqual([
    ["a1", 0.2],
    ["members", 0.05],
    ["builds", 0.25],
  ]);
  expect(costs("2026-12-25")).toEqual([
    ["a1", 0.0375],
    ["a2", 0.0125],
  ]);
});

it("reads again only the latest days once a dataset was read, and keeps what failed to read", async () => {
  const book = ledger();
  const first = cloudflare({
    workersInvocationsAdaptive: [
      { dimensions: { date: "2026-12-01" }, sum: { requests: 11e6 } },
      { dimensions: { date: "2026-12-25" }, sum: { requests: 1e6 } },
    ],
  });
  await book.read(first.ask, "acct", AGENTS, NOW);
  expect(
    first.asked.find((one) => one.query.includes("workersInvocationsAdaptive"))?.variables,
  ).toMatchObject({
    account: "acct",
    start: "2026-11-26",
    end: "2026-12-26",
  });

  const later = NOW + 3_600_000;
  const second = cloudflare(
    {
      workersInvocationsAdaptive: [{ dimensions: { date: "2026-12-25" }, sum: { requests: 3e6 } }],
    },
    new Set(["containersUsageAdaptiveGroups"]),
  );
  await book.read(second.ask, "acct", AGENTS, later);
  expect(
    second.asked.find((one) => one.query.includes("workersInvocationsAdaptive"))?.variables,
  ).toMatchObject({
    start: "2026-12-24",
  });
  const report = book.bill("ada", "2026-12", NO_BUILDS);
  const workers = report.rows.filter((row) => row.product === "workers").map((row) => row.cost);
  expect(workers.map((cost) => cost.toFixed(2))).toEqual(["0.30", "0.90"]);
  expect(report.problem).toBe("Containers: no containersUsageAdaptiveGroups for you");
  expect(report.readAt).toBe(later);
});

it("groups matching analytics failures and allows a new key to retry immediately", async () => {
  const book = ledger();
  await book.read(
    async () => {
      throw new Error("bad key");
    },
    "acct",
    AGENTS,
    NOW,
  );
  expect(book.bill("ada", "2026-12", NO_BUILDS).problem?.match(/bad key/g)).toHaveLength(1);
  expect(book.readAt()).toBe(NOW);
  book.invalidate();
  expect(book.readAt()).toBeUndefined();
});

it("splits a window whose answer fills the rows it may have", async () => {
  const book = ledger();
  const asked: Array<AnalyticsQuery> = [];
  const ask = async (query: AnalyticsQuery): Promise<JsonObject> => {
    asked.push(query);
    const isWorkers = query.query.includes("workersInvocationsAdaptive");
    const wide = query.variables["start"] !== query.variables["end"];
    const rows = Array.from({ length: isWorkers && wide ? 10_000 : 1 }, () => ({
      dimensions: { date: String(query.variables["start"]) },
      sum: { requests: 1e6 },
    }));
    return { data: { viewer: { accounts: [{ workersInvocationsAdaptive: rows }] } } };
  };
  await book.read(ask, "acct", AGENTS, NOW);
  const days = asked.filter((one) => one.query.includes("workersInvocationsAdaptive")).length;
  expect(days).toBeGreaterThan(31);
  expect(book.months().since).toBe("2026-11-26");
  // Of 26 days of a million requests, those after the ten million included.
  const report = book.bill("ada", "2026-12", NO_BUILDS);
  expect(report.rows.filter((row) => row.product === "workers")).toHaveLength(16);
});

it("asks R2's operations by time, the rest by date, declaring only the variables each uses", () => {
  const byTime = datasetQuery(
    { body: (filter) => `r2OperationsAdaptiveGroups(${filter}) { x }`, byTime: true },
    "acct",
    "2026-12-01",
    "2026-12-26",
  );
  expect(byTime.query).toContain("$from: Time!, $to: Time!");
  expect(byTime.query).toContain("filter: { datetime_geq: $from, datetime_lt: $to }");
  expect(byTime.variables).toEqual({
    account: "acct",
    from: "2026-12-01T00:00:00Z",
    to: "2026-12-27T00:00:00Z",
    limit: 10_000,
  });
  const byDate = datasetQuery(
    { body: (filter) => `x(${filter}) { y }` },
    "acct",
    "2026-12-01",
    "2026-12-26",
  );
  expect(byDate.query).toContain("$start: Date!, $end: Date!");
  expect(byDate.query).not.toContain("$from");
});

it("reads a day with more rows than one answer holds in parts of it, and counts them all", async () => {
  const book = ledger();
  const asked: Array<AnalyticsQuery> = [];
  const ask = async (query: AnalyticsQuery): Promise<JsonObject> => {
    asked.push(query);
    const field = /accountTag: \$account \}\) \{ (\w+)\(/.exec(query.query)?.[1] ?? "";
    if (field !== "containersUsageAdaptiveGroups") {
      return { data: { viewer: { accounts: [{ [field]: [] }] } } };
    }
    const from = query.variables["from"];
    const to = query.variables["to"];
    const isOneDay =
      query.variables["start"] === "2026-12-25" && query.variables["end"] === "2026-12-25";
    const hours =
      typeof from === "string" && typeof to === "string"
        ? (Date.parse(to) - Date.parse(from)) / 3_600_000
        : 24;
    const isBusy = isOneDay || (typeof from === "string" && from.startsWith("2026-12-25"));
    const wide = query.variables["start"] !== query.variables["end"];
    // A busy day has 1,000 instances an hour, so a whole day or a window of more than nine hours fills an answer.
    const count = wide ? 10_000 : isBusy ? (hours >= 10 ? 10_000 : hours * 1000) : 1;
    const rows = Array.from({ length: count }, (_, index) =>
      container("2026-12-25", `o-${index}`, 0, 1),
    );
    return { data: { viewer: { accounts: [{ containersUsageAdaptiveGroups: rows }] } } };
  };
  await book.read(ask, "acct", AGENTS, NOW);
  expect(book.bill("ada", "2026-12", NO_BUILDS).problem).toBeUndefined();
  const parts = asked.filter(
    (one) => typeof one.variables["from"] === "string" && one.query.includes("containers"),
  );
  expect(parts.length).toBeGreaterThan(2);
  expect(parts.every((one) => String(one.variables["from"]).startsWith("2026-12-25"))).toBe(true);
  // 24 hours of 1,000 instances that each used a CPU-second, at $0.00002 a second.
  expect(book.jump("2026-12-25", { ...USUAL_ALERTS, times: 0, least: 0, day: 0 })?.text).toContain(
    "Cloudflare cost $0.48 on 2026-12-25",
  );
});

it("says in an alert which products could not be counted", () => {
  const costs = days([["2026-12-20", { durableObjects: 30 }]]);
  expect(jumpOf("2026-12-20", costs, USUAL_ALERTS, ["Containers"])?.text).toContain(
    "Not counted, as Cloudflare's analytics for them could not be read: Containers.",
  );
});

it("says why Cloudflare gave no rows", () => {
  expect(() =>
    answerRows({ errors: [{ message: "not authorized for that account" }] }, "x"),
  ).toThrow("not authorized for that account");
  expect(() => answerRows({ data: { viewer: { accounts: [] } } }, "x")).toThrow("no account");
  expect(answerRows({ data: { viewer: { accounts: [{ x: null }] } } }, "x")).toEqual([]);
});

const days = (entries: Array<[string, Record<string, number>]>) =>
  new Map(entries.map(([day, products]) => [day, new Map(Object.entries(products))]));

it("tells of a product that costs three times its usual, or a dear day", () => {
  const usual = Array.from({ length: 7 }, (_, index): [string, Record<string, number>] => [
    `2026-12-1${index}`,
    { builds: 0.5, containers: 2 },
  ]);
  expect(
    jumpOf("2026-12-20", days([...usual, ["2026-12-20", { builds: 8, containers: 2.5 }]])),
  ).toEqual({
    text: "Cloudflare cost $10.50 on 2026-12-20 at list price: Workers Builds $8.00 (usually $0.50 a day).",
    jumped: true,
  });
  expect(
    jumpOf("2026-12-20", days([...usual, ["2026-12-20", { builds: 1.4, containers: 5 }]])),
  ).toBeUndefined();
  expect(jumpOf("2026-12-20", days([["2026-12-20", { d1: 4 }]]))?.text).toBe(
    "Cloudflare cost $4.00 on 2026-12-20 at list price: D1 $4.00 (usually $0.00 a day).",
  );
  const dear = Array.from({ length: 8 }, (_, index): [string, Record<string, number>] => [
    `2026-12-1${index}`,
    { builds: 8, d1: 4 },
  ]);
  const alerts = { ...USUAL_ALERTS, times: 5, least: 0, day: 13 };
  expect(jumpOf("2026-12-17", days(dear), alerts)).toBeUndefined();
  expect(
    jumpOf("2026-12-20", days([...usual, ["2026-12-20", { builds: 2.4 }]]), alerts),
  ).toBeUndefined();
  expect(
    jumpOf("2026-12-20", days([...usual, ["2026-12-20", { builds: 2.5, r2: 0 }]]), alerts)?.text,
  ).toBe(
    "Cloudflare cost $2.50 on 2026-12-20 at list price: Workers Builds $2.50 (usually $0.50 a day).",
  );
  expect(jumpOf("2026-12-17", days(dear))).toBeUndefined();
  expect(jumpOf("2026-12-17", days(dear), { ...USUAL_ALERTS, day: 10 })).toEqual({
    text: "Cloudflare cost $12.00 on 2026-12-17 at list price, as much as on the days before.",
    jumped: false,
  });
});

it("names the dearest agents and jobs of a day, and briefs the agent that looks into it", async () => {
  const book = ledger();
  const { ask } = cloudflare({
    containersUsageAdaptiveGroups: [
      container("2026-12-25", "o-a1", 2, 0),
      container("2026-12-25", "o-job", 1, 0),
      container("2026-12-25", "o-unknown", 5, 0),
    ],
    durableObjectsPeriodicGroups: [
      { dimensions: { date: "2026-12-25", name: "a1", objectId: "o-a1" }, sum: { duration: 0 } },
      {
        dimensions: { date: "2026-12-25", name: "ada:nightly", objectId: "o-job" },
        sum: { duration: 0 },
      },
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  expect(book.dearest("2026-12-25", 5).map(({ payer }) => payer)).toEqual([
    { agentId: "a1" },
    { source: "job:nightly" },
  ]);
  const of = {
    text: "Cloudflare cost $9.00 on 2026-12-25 at list price.",
    day: "2026-12-25",
    account: "acct",
    usage: "https://agents.example/usage",
    dearest: [{ name: "Build things (agent a1)", cost: 0.12 }],
    mayFix: true,
  };
  const task = investigationTask(of);
  expect(task).toContain("Cloudflare cost $9.00 on 2026-12-25");
  expect(task).toContain("Build things (agent a1) $0.12");
  expect(task).toContain("account acct");
  expect(task).toContain("automatic cost-fix mode");
  const report = investigationTask({ ...of, mayFix: false });
  expect(report).toContain("report only");
  expect(report).not.toMatch(/merge and release|changed and released/);
});

const twoObjectsOfA1 = (duration: number, more: Array<JsonObject> = []) => ({
  durableObjectsPeriodicGroups: [
    { dimensions: { date: "2026-12-25", name: "a1", objectId: "o-a1" }, sum: { duration } },
    { dimensions: { date: "2026-12-25", name: "a1", objectId: "o-a1b" }, sum: { duration } },
    ...more,
  ],
});

it("writes on a reread only the figures that changed, once each however many rows made them", async () => {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
  const writes: Array<string> = [];
  const book = new CloudflareLedger({
    exec: (query, ...bindings) => {
      if (/^\s*(INSERT|DELETE|UPDATE)/.test(query) && !query.includes("cloudflare_reads")) {
        writes.push(query.trim().split(/\s+/).slice(0, 3).join(" "));
      }
      return sql.exec(query, ...bindings);
    },
  });
  const gone = { dimensions: { date: "2026-12-26", name: "a2", objectId: "o-a2" } };
  await book.read(
    cloudflare(twoObjectsOfA1(10, [{ ...gone, sum: { duration: 5 } }])).ask,
    "acct",
    AGENTS,
    NOW,
  );
  expect(writes.filter((write) => write.includes("cloudflare_usage"))).toHaveLength(2);
  writes.length = 0;

  await book.read(cloudflare(twoObjectsOfA1(10)).ask, "acct", AGENTS, NOW + 60_000);
  expect(writes).toEqual(["DELETE FROM cloudflare_usage"]);
  writes.length = 0;

  await book.read(cloudflare(twoObjectsOfA1(20)).ask, "acct", AGENTS, NOW + 120_000);
  expect(writes).toEqual(["INSERT INTO cloudflare_usage"]);
  expect(
    sql.exec("SELECT day, subject, quantity FROM cloudflare_usage ORDER BY day").toArray(),
  ).toEqual([{ day: "2026-12-25", subject: "agent:a1", quantity: 40 }]);
});

const COPY = "cloud-agents-test-my1";

/** Cloudflare's list of namespaces, and its Workers with what each is bound to, in pages of one namespace. */
function account(workers: Record<string, Array<JsonObject>>, modified = "1") {
  const asked: Array<string> = [];
  const namespaces = [
    { id: "napp", script: "app" },
    { id: "ncopy", script: COPY },
  ];
  const read = async (path: string) => {
    asked.push(path);
    const page = /namespaces\?.*page=(\d+)$/.exec(path)?.[1];
    if (page !== undefined) {
      return { result: namespaces.slice(Number(page) - 1, Number(page)), total: 2 };
    }
    const worker = /^workers\/scripts\/(.+)\/settings$/.exec(path)?.[1];
    return worker === undefined
      ? {
          result: [COPY, ...Object.keys(workers)].map((id) => ({ id, modified_on: modified })),
          total: undefined,
        }
      : { result: { bindings: workers[worker] ?? [] }, total: undefined };
  };
  return { read, asked };
}

const d1 = (id: string) => ({ type: "d1", name: "DB", id });
const bucket = (name: string) => ({ type: "r2_bucket", name: "FILES", bucket_name: name });

it("counts databases, buckets and objects for the Worker that uses them, and a test copy for its agent", async () => {
  const book = ledger();
  const { read, asked } = account({
    app: [d1("db"), d1("db-2"), bucket("files")],
    search: [d1("db"), { type: "plain_text", name: "X" }],
  });
  await book.resources.readNamespaces(read);
  await book.resources.readWorkers(read);
  book.resources.noteDeploy("a1", COPY);
  const day = "2026-12-25";
  const rowsWritten = (databaseId: string, millions: number) => ({
    dimensions: { date: day, databaseId },
    sum: { rowsRead: 0, rowsWritten: millions * 1e6 },
  });
  const { ask } = cloudflare({
    containersUsageAdaptiveGroups: [
      ...spentAllowance.containersUsageAdaptiveGroups,
      ...["ncopy", "napp", "ndeleted"].map((applicationId) => {
        const one = container(day, `o-${applicationId}`, 1, 0);
        return { ...one, dimensions: { ...one.dimensions, applicationId } };
      }),
    ],
    durableObjectsPeriodicGroups: [
      {
        dimensions: { date: day, name: "ada:retry", objectId: "o-ncopy", namespaceId: "ncopy" },
        sum: { duration: 0 },
      },
    ],
    d1AnalyticsAdaptiveGroups: [
      rowsWritten("db", 60),
      rowsWritten("db-2", 30),
      rowsWritten("db-alone", 10),
    ],
    r2StorageAdaptiveGroups: [
      { dimensions: { date: day, bucketName: "files" }, max: { payloadSize: 1e13 } },
      { dimensions: { date: day, bucketName: "backup" }, max: { payloadSize: 1e13 } },
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  const rows = book
    .bill("ada", "2026-12", NO_BUILDS)
    .rows.filter((row) => row.day === day)
    .map(({ product, agentId, source = "", cost }) =>
      [product, agentId ?? source, cost.toFixed(2)].join(" "),
    );
  const hour = "0.06";
  expect(new Set(rows)).toEqual(
    new Set([
      `testCopies a1 ${hour}`,
      `containers worker:app ${hour}`,
      // Its application's id is all Cloudflare still says of it.
      `containers gone ${hour}`,
      "d1 worker:app 45.00",
      "d1 d1:db-alone 5.00",
      "r2 worker:app 4.78",
      "r2 r2:backup 4.78",
    ]),
  );
  expect(book.spentByAgent(() => NO_BUILDS).get("a1")).toBeCloseTo(Number(hour), 2);

  const settings = () => asked.filter((path) => path.endsWith("/settings")).length;
  expect(settings()).toBe(2);
  await book.resources.readWorkers(read);
  expect(settings()).toBe(2);
  const changed = account({ app: [], search: [d1("db")] }, "2");
  await book.resources.readWorkers(changed.read);
  expect(book.resources.workerOf()("d1:db")).toBe("search");
});

it("reads again what it had kept before it told databases, buckets and Workers apart", async () => {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
  const { ask, asked } = cloudflare({});
  await new CloudflareLedger(sql).read(ask, "acct", AGENTS, NOW);
  expect(new CloudflareLedger(sql).readAt()).toBe(NOW);
  sql.exec("DROP TABLE cloudflare_owned");
  const book = new CloudflareLedger(sql);
  expect(book.readAt()).toBeUndefined();
  asked.length = 0;
  await book.read(ask, "acct", AGENTS, NOW);
  expect(
    asked.every(({ variables }) => "from" in variables || variables["start"] === "2026-11-26"),
  ).toBe(true);
});

it("reads object and resource names once for a full account refresh", async () => {
  const sql = nodeSql();
  const reads: Array<string> = [];
  const book = new CloudflareLedger({
    exec: (query, ...bindings) => {
      if (query.startsWith("SELECT")) {
        reads.push(query);
      }
      return sql.exec(query, ...bindings);
    },
  });
  const date = "2026-12-25";
  const { ask } = cloudflare({
    ...twoObjectsOfA1(10, [
      {
        dimensions: { date, objectId: "o-job", name: "ada:nightly", namespaceId: "abc" },
        sum: { duration: 0 },
      },
    ]),
    containersUsageAdaptiveGroups: [
      container(date, "o-job", 1, 100),
      container("2026-12-26", "o-job", 1, 100),
    ],
  });
  await book.read(ask, "acct", AGENTS, NOW);
  for (const table of ["cloudflare_objects", "cloudflare_owned"]) {
    expect(reads.filter((query) => query.includes(`FROM ${table}`))).toHaveLength(1);
  }
});

it("charges a test copy created while the container readings are in flight to its agent", async () => {
  const book = ledger();
  const date = "2026-12-25";
  const { ask } = cloudflare({
    durableObjectsPeriodicGroups: [
      {
        dimensions: { date, objectId: "o-job", name: "ada:nightly", namespaceId: "abc" },
        sum: { duration: 0 },
      },
    ],
    containersUsageAdaptiveGroups: [
      {
        dimensions: { date, instanceId: "o-job", applicationId: "abc" },
        sum: { cpuTimeSec: 60_000 },
      },
    ],
  });
  const requested = Promise.withResolvers<void>();
  const deployed = Promise.withResolvers<void>();
  const reading = book.read(
    async (query) => {
      if (query.query.includes("containersUsageAdaptiveGroups")) {
        requested.resolve();
        await deployed.promise;
      }
      return ask(query);
    },
    "acct",
    AGENTS,
    NOW,
  );
  await requested.promise;
  book.resources.noteDeploy("a1", COPY);
  book.resources.own("namespace:abc", COPY);
  deployed.resolve();
  await reading;
  const { rows } = book.bill("ada", "2026-12", NO_BUILDS);
  expect(rows).toMatchObject([{ product: "testCopies", agentId: "a1" }]);
  expect(rows[0]?.cost).toBeCloseTo(0.75);
});
