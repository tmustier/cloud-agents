import { CloudflareResources } from "./cloudflare-resources";
import type { Payer } from "./cloudflare-resources";
import type { CostSource } from "./cost-sources";
import { FIX_COSTS, REPORT_COSTS } from "./agent-rules";
import { USUAL_ALERTS } from "./cost-settings";
import type { CostAlerts } from "./cost-settings";
import type { JsonObject } from "@earendil-works/pi-durable";
import { formatError, isJsonObject } from "./parse";
import type { Sql } from "./sql";
import { isTestCopyName } from "./test-copy";

export type CloudflareProduct =
  | "sandboxes"
  | "jobs"
  | "testCopies"
  | "containers"
  | "durableObjects"
  | "workers"
  | "r2"
  | "d1"
  | "builds";

export type CloudflareRow = {
  day: string;
  product: CloudflareProduct;
  agentId?: string;
  source?: CostSource;
  cost: number;
};

export type CloudflareBill = {
  readAt?: number;
  problem?: string;
  plan: number;
  rows: Array<CloudflareRow>;
};

export type BuildMinutes = ReadonlyMap<string, ReadonlyMap<string, number>>;

export type MeterName =
  | "containerCpu"
  | "containerMemory"
  | "containerDisk"
  | "containerEgress"
  | "workerRequests"
  | "workerCpu"
  | "objectRequests"
  | "objectDuration"
  | "objectRowsRead"
  | "objectRowsWritten"
  | "objectStorage"
  | "r2ClassA"
  | "r2ClassB"
  | "r2Storage"
  | "d1RowsRead"
  | "d1RowsWritten"
  | "d1Storage"
  | "buildMinutes";

type Meter = {
  product: "containers" | "durableObjects" | "workers" | "r2" | "d1" | "builds";
  price: number;
  included: number;
  isLevel?: true;
};

const MILLION = 1_000_000;
const GIB = 2 ** 30;
const GB = 1e9;

// Workers Paid list prices and allowances, from Cloudflare's pricing pages on 26 December 2026.
const METERS: Record<MeterName, Meter> = {
  containerCpu: { product: "containers", price: 0.00002, included: 375 * 60 },
  containerMemory: { product: "containers", price: 0.0000025, included: 25 * 3600 },
  containerDisk: { product: "containers", price: 0.00000007, included: 200 * 3600 },
  // agent-default (not a user rule): 2026-12-26 — the North America and Europe rate, where the sandboxes run.
  containerEgress: { product: "containers", price: 0.025, included: 1000 },
  workerRequests: { product: "workers", price: 0.3 / MILLION, included: 10 * MILLION },
  workerCpu: { product: "workers", price: 0.02 / MILLION, included: 30 * MILLION },
  objectRequests: { product: "durableObjects", price: 0.15 / MILLION, included: MILLION },
  objectDuration: { product: "durableObjects", price: 12.5 / MILLION, included: 400_000 },
  objectRowsRead: { product: "durableObjects", price: 0.001 / MILLION, included: 25_000 * MILLION },
  objectRowsWritten: { product: "durableObjects", price: 1 / MILLION, included: 50 * MILLION },
  objectStorage: { product: "durableObjects", price: 0.2, included: 5, isLevel: true },
  r2ClassA: { product: "r2", price: 4.5 / MILLION, included: MILLION },
  r2ClassB: { product: "r2", price: 0.36 / MILLION, included: 10 * MILLION },
  // Accounts that subscribed before 2027 pay this until 15 March 2027, then $0.0185.
  r2Storage: { product: "r2", price: 0.015, included: 10, isLevel: true },
  d1RowsRead: { product: "d1", price: 0.001 / MILLION, included: 25_000 * MILLION },
  d1RowsWritten: { product: "d1", price: 1 / MILLION, included: 50 * MILLION },
  d1Storage: { product: "d1", price: 0.75, included: 5, isLevel: true },
  buildMinutes: { product: "builds", price: 0.005, included: 6000 },
};

export function containerUsd(sum: JsonObject): number {
  const { cpuTimeSec, allocatedMemory, allocatedDisk, txBytes } = sum;
  if (
    typeof cpuTimeSec !== "number" ||
    typeof allocatedMemory !== "number" ||
    typeof allocatedDisk !== "number" ||
    typeof txBytes !== "number" ||
    ![cpuTimeSec, allocatedMemory, allocatedDisk, txBytes].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  ) {
    throw new Error("Incomplete Cloudflare container meters");
  }
  return (
    cpuTimeSec * METERS.containerCpu.price +
    (allocatedMemory / GIB) * METERS.containerMemory.price +
    (allocatedDisk / GB) * METERS.containerDisk.price +
    (txBytes / GB) * METERS.containerEgress.price
  );
}

export function allocationUsd(size: { memoryMib: number; diskMb: number }, ms: number): number {
  return (
    (ms / 1000) *
    ((size.memoryMib / 1024) * METERS.containerMemory.price +
      (size.diskMb / 1000) * METERS.containerDisk.price)
  );
}

const WORKERS_PAID_MONTHLY_USD = 5;

const R2_FREE = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"]);
const R2_CLASS_A = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);

export type Reading = { day: string; meter: MeterName; subject: string; quantity: number };

type Share = Omit<Reading, "quantity"> & { cost: number };

type Dataset = {
  name: string;
  field: string;
  meters: ReadonlyArray<MeterName>;
  body: (filter: string) => string;
  byTime?: true;
  read: (row: JsonObject, known: Known) => Array<Reading>;
};

type Known = {
  agents: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
  workerOf: (resource: string) => string | undefined;
};

// A container's namespace id is that of its application without the hyphens.
function containerSubject(name: string, namespace: string, { agents, workerOf }: Known): string {
  if (agents.has(name)) {
    return `agent:${name}`;
  }
  const job = /^[^:]+:([a-z0-9][a-z0-9-]*)$/.exec(name)?.[1];
  return job !== undefined && !isTestCopyName(workerOf(namespace))
    ? `job:${job}`
    : named(namespace);
}

const named = (subject: string): string => (/:(?:__unknown__)?$/.test(subject) ? "" : subject);

const namespaceOf = (id: unknown): string => `namespace:${text(id).replaceAll("-", "")}`;

const DATASETS: ReadonlyArray<Dataset> = [
  {
    name: "Durable Objects",
    field: "durableObjectsPeriodicGroups",
    meters: ["objectDuration", "objectRowsRead", "objectRowsWritten"],
    body: (filter) =>
      `durableObjectsPeriodicGroups(${filter}) {
        dimensions { date name objectId namespaceId } sum { duration rowsRead rowsWritten } }`,
    read: (row, { agents }) => {
      const dimensions = part(row, "dimensions");
      const sum = part(row, "sum");
      const name = text(dimensions["name"]);
      const subject = agents.has(name)
        ? `agent:${name}`
        : named(namespaceOf(dimensions["namespaceId"]));
      return readings(text(dimensions["date"]), subject, {
        objectDuration: amount(sum["duration"]),
        objectRowsRead: amount(sum["rowsRead"]),
        objectRowsWritten: amount(sum["rowsWritten"]),
      });
    },
  },
  {
    name: "Containers",
    field: "containersUsageAdaptiveGroups",
    meters: ["containerCpu", "containerMemory", "containerDisk", "containerEgress"],
    // A container's instance has the id of the Durable Object that runs it.
    body: (filter) =>
      `containersUsageAdaptiveGroups(${filter}) {
        dimensions { date instanceId applicationId } sum { cpuTimeSec allocatedMemory allocatedDisk txBytes } }`,
    read: (row, known) => {
      const dimensions = part(row, "dimensions");
      const sum = part(row, "sum");
      const name = known.names.get(text(dimensions["instanceId"])) ?? "";
      const subject = containerSubject(name, namespaceOf(dimensions["applicationId"]), known);
      return readings(text(dimensions["date"]), subject, {
        containerCpu: amount(sum["cpuTimeSec"]),
        containerMemory: amount(sum["allocatedMemory"]) / GIB,
        containerDisk: amount(sum["allocatedDisk"]) / GB,
        containerEgress: amount(sum["txBytes"]) / GB,
      });
    },
  },
  {
    name: "Durable Object requests",
    field: "durableObjectsInvocationsAdaptiveGroups",
    meters: ["objectRequests"],
    body: (filter) =>
      `durableObjectsInvocationsAdaptiveGroups(${filter}) {
        dimensions { date namespaceId } sum { requests } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      return readings(text(dimensions["date"]), named(namespaceOf(dimensions["namespaceId"])), {
        objectRequests: amount(part(row, "sum")["requests"]),
      });
    },
  },
  {
    name: "Durable Object storage",
    field: "durableObjectsSqlStorageGroups",
    meters: ["objectStorage"],
    body: (filter) =>
      `durableObjectsSqlStorageGroups(${filter}) { dimensions { date namespaceId } max { storedBytes } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      return readings(text(dimensions["date"]), named(namespaceOf(dimensions["namespaceId"])), {
        objectStorage: amount(part(row, "max")["storedBytes"]) / GB,
      });
    },
  },
  {
    name: "Workers",
    field: "workersInvocationsAdaptive",
    meters: ["workerRequests", "workerCpu"],
    body: (filter) =>
      `workersInvocationsAdaptive(${filter}) {
        dimensions { date eventType scriptName } sum { requests cpuTimeUs } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      const sum = part(row, "sum");
      return readings(text(dimensions["date"]), named(`worker:${text(dimensions["scriptName"])}`), {
        // Tail Workers' invocations are not billed as requests; their CPU time is.
        workerRequests: dimensions["eventType"] === "tail" ? 0 : amount(sum["requests"]),
        workerCpu: amount(sum["cpuTimeUs"]) / 1000,
      });
    },
  },
  {
    name: "R2 operations",
    field: "r2OperationsAdaptiveGroups",
    meters: ["r2ClassA", "r2ClassB"],
    byTime: true,
    body: (filter) =>
      `r2OperationsAdaptiveGroups(${filter}) {
        dimensions { date actionType bucketName } sum { requests } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      const action = text(dimensions["actionType"]);
      const requests = R2_FREE.has(action) ? 0 : amount(part(row, "sum")["requests"]);
      return readings(text(dimensions["date"]), named(`r2:${text(dimensions["bucketName"])}`), {
        r2ClassA: R2_CLASS_A.has(action) ? requests : 0,
        r2ClassB: R2_CLASS_A.has(action) ? 0 : requests,
      });
    },
  },
  {
    name: "R2 storage",
    field: "r2StorageAdaptiveGroups",
    meters: ["r2Storage"],
    body: (filter) =>
      `r2StorageAdaptiveGroups(${filter}) {
        dimensions { date bucketName } max { payloadSize metadataSize } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      const max = part(row, "max");
      return readings(text(dimensions["date"]), named(`r2:${text(dimensions["bucketName"])}`), {
        r2Storage: (amount(max["payloadSize"]) + amount(max["metadataSize"])) / GB,
      });
    },
  },
  {
    name: "D1",
    field: "d1AnalyticsAdaptiveGroups",
    meters: ["d1RowsRead", "d1RowsWritten"],
    body: (filter) =>
      `d1AnalyticsAdaptiveGroups(${filter}) {
        dimensions { date databaseId } sum { rowsRead rowsWritten } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      const sum = part(row, "sum");
      return readings(text(dimensions["date"]), named(`d1:${text(dimensions["databaseId"])}`), {
        d1RowsRead: amount(sum["rowsRead"]),
        d1RowsWritten: amount(sum["rowsWritten"]),
      });
    },
  },
  {
    name: "D1 storage",
    field: "d1StorageAdaptiveGroups",
    meters: ["d1Storage"],
    body: (filter) =>
      `d1StorageAdaptiveGroups(${filter}) {
        dimensions { date databaseId } max { databaseSizeBytes } }`,
    read: (row) => {
      const dimensions = part(row, "dimensions");
      return readings(text(dimensions["date"]), named(`d1:${text(dimensions["databaseId"])}`), {
        d1Storage: amount(part(row, "max")["databaseSizeBytes"]) / GB,
      });
    },
  },
  {
    name: "Workers Builds",
    field: "workersBuildsBuildMinutesAdaptiveGroups",
    meters: ["buildMinutes"],
    body: (filter) =>
      `workersBuildsBuildMinutesAdaptiveGroups(${filter}) { dimensions { date } sum { buildMinutes } }`,
    read: (row) =>
      readings(text(part(row, "dimensions")["date"]), "", {
        buildMinutes: amount(part(row, "sum")["buildMinutes"]),
      }),
  },
];

const OBJECTS = "durableObjectsPeriodicGroups";

function readings(
  day: string,
  subject: string,
  amounts: Partial<Record<MeterName, number>>,
): Array<Reading> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return [];
  }
  return Object.entries(amounts).flatMap(([meter, quantity]) =>
    isMeterName(meter) && quantity > 0 ? [{ day, meter, subject, quantity }] : [],
  );
}

function isMeterName(name: string): name is MeterName {
  return Object.hasOwn(METERS, name);
}

function part(row: JsonObject, key: string): JsonObject {
  const value = row[key];
  return isJsonObject(value) ? value : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function amount(value: unknown): number {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0;
  return Number.isFinite(number) && number > 0 ? number : 0;
}

export type AnalyticsQuery = { query: string; variables: Record<string, string | number> };

// agent-default (not a user rule): 2026-12-26 — rows asked for at once; a window that fills them is split in two.
const LIMIT = 10_000;

export type TimeWindow = { from: string; to: string };

export function datasetQuery(
  dataset: Pick<Dataset, "body" | "byTime">,
  account: string,
  start: string,
  end: string,
  window?: TimeWindow,
): AnalyticsQuery {
  const [declared, filter, variables] =
    window !== undefined || dataset.byTime === true
      ? [
          "$from: Time!, $to: Time!",
          "filter: { datetime_geq: $from, datetime_lt: $to }",
          window ?? { from: `${start}T00:00:00Z`, to: `${dayAfter(end)}T00:00:00Z` },
        ]
      : [
          "$start: Date!, $end: Date!",
          "filter: { date_geq: $start, date_leq: $end }",
          { start, end },
        ];
  return {
    query: `query ($account: string!, ${declared}, $limit: uint64!) {
  viewer { accounts(filter: { accountTag: $account }) { ${dataset.body(`limit: $limit, ${filter}`)} } }
}`,
    variables: { account, ...variables, limit: LIMIT },
  };
}

export function answerRows(answer: JsonObject, field: string): Array<JsonObject> {
  const errors = Array.isArray(answer["errors"]) ? answer["errors"].filter(isJsonObject) : [];
  if (errors.length > 0) {
    throw new Error(errors.map((error) => text(error["message"]) || "an error").join("; "));
  }
  const accounts = part(answer, "data")["viewer"];
  const account = isJsonObject(accounts) ? accounts["accounts"] : undefined;
  const first = Array.isArray(account) ? account[0] : undefined;
  if (!isJsonObject(first)) {
    throw new Error("Cloudflare's answer has no account; the token may be for another one");
  }
  const rows = first[field];
  if (rows === null || rows === undefined) {
    return [];
  }
  if (!Array.isArray(rows)) {
    throw new TypeError(`Cloudflare's ${field} is not a list`);
  }
  return rows.filter(isJsonObject);
}

const DAY_MS = 86_400_000;
// agent-default (not a user rule): 2026-12-26 — Cloudflare's analytics go back no further than 4 weeks and 4 days.
const REACH_DAYS = 30;
// agent-default (not a user rule): 2026-12-26 — days read again each time, as Cloudflare's counts of them still grow.
const REREAD_DAYS = 2;

const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const dayAfter = (day: string) => utcDay(Date.parse(day) + DAY_MS);

function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS);
}

type ReadRow = {
  dataset: string;
  read_at: number | null;
  good_at: number | null;
  problem: string | null;
};

const usageKey = ({ day, meter, subject }: { day: string; meter: string; subject: string }) =>
  JSON.stringify([day, meter, subject]);

export class CloudflareLedger {
  readonly resources: CloudflareResources;
  readonly #sql: Sql;
  #version = 0;

  get version(): number {
    return this.#version + this.resources.version;
  }

  constructor(sql: Sql) {
    this.#sql = sql;
    const namedResources =
      sql.exec("SELECT name FROM sqlite_master WHERE name = 'cloudflare_owned'").toArray().length >
      0;
    this.resources = new CloudflareResources(sql);
    sql.exec(`CREATE TABLE IF NOT EXISTS cloudflare_usage (
      day TEXT NOT NULL, meter TEXT NOT NULL, subject TEXT NOT NULL, quantity REAL NOT NULL,
      PRIMARY KEY (day, meter, subject)) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS cloudflare_objects (
      object_id TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS cloudflare_reads (
      dataset TEXT PRIMARY KEY, read_at INTEGER, good_at INTEGER, problem TEXT)`);
    if (!namedResources) {
      sql.exec("UPDATE cloudflare_reads SET read_at = NULL, good_at = NULL");
    }
  }

  invalidate(): void {
    this.#sql.exec("UPDATE cloudflare_reads SET read_at = NULL");
    this.#version += 1;
  }

  readAt(): number | undefined {
    const reads = this.#reads();
    const times = DATASETS.map(({ name }) => reads.get(name)?.read_at ?? undefined);
    return times.every((time) => time !== undefined) ? Math.min(...times) : undefined;
  }

  async read(
    ask: (query: AnalyticsQuery) => Promise<JsonObject>,
    account: string,
    agents: ReadonlySet<string>,
    now: number,
  ): Promise<void> {
    const reads = this.#reads();
    const today = utcDay(now);
    const earliest = utcDay(now - REACH_DAYS * DAY_MS);
    const names = this.#names();
    const readOne = async (dataset: Dataset) => {
      const good = reads.get(dataset.name)?.good_at ?? undefined;
      const after = good === undefined ? earliest : utcDay(good - REREAD_DAYS * DAY_MS);
      const start = after > earliest ? after : earliest;
      let problem: string | undefined;
      try {
        const rows = await readWindow(ask, dataset, account, start, today);
        if (dataset.field === OBJECTS) {
          this.#name(rows, names);
        }
        let workerOf: Known["workerOf"] | undefined;
        const known: Known = {
          agents,
          names,
          workerOf: (resource) => {
            workerOf ??= this.resources.workerOf();
            return workerOf(resource);
          },
        };
        this.#keep(
          dataset.meters,
          start,
          today,
          rows.flatMap((row) => dataset.read(row, known)),
        );
      } catch (error) {
        problem = `${dataset.name}: ${formatError(error).slice(0, 300)}`;
      }
      this.#sql.exec(
        `INSERT INTO cloudflare_reads (dataset, read_at, good_at, problem) VALUES (?, ?, ?, ?)
         ON CONFLICT (dataset) DO UPDATE SET read_at = excluded.read_at,
           good_at = COALESCE(excluded.good_at, good_at), problem = excluded.problem`,
        dataset.name,
        now,
        problem === undefined ? now : null,
        problem ?? null,
      );
    };
    const objects = DATASETS.find(({ field }) => field === OBJECTS);
    if (objects !== undefined) {
      await readOne(objects);
    }
    await Promise.all(
      DATASETS.flatMap((dataset) => (dataset === objects ? [] : [readOne(dataset)])),
    );
  }

  months(): MonthsRead {
    const rows = this.#sql
      .exec<{ month: string; first: string }>(
        `WITH RECURSIVE m(day) AS (
           SELECT MIN(day) FROM cloudflare_usage
           UNION ALL
           SELECT (SELECT MIN(day) FROM cloudflare_usage WHERE day > substr(m.day, 1, 7) || '-31')
           FROM m WHERE m.day IS NOT NULL
         )
         SELECT substr(day, 1, 7) AS month, day AS first FROM m WHERE day IS NOT NULL`,
      )
      .toArray();
    return { months: rows.map(({ month }) => month), since: rows[0]?.first };
  }

  bill(owner: string, month: string, builds: BuildMinutes): CloudflareBill {
    const mine = new Set(
      this.#sql
        .exec<{ id: string }>("SELECT id FROM agents WHERE owner = ?", owner)
        .toArray()
        .map(({ id }) => id),
    );
    const payerOf = this.resources.payers();
    const rows = new Map<string, CloudflareRow>();
    for (const { day, meter, subject, cost } of this.#shares(month, builds)) {
      const row = rowOf(day, METERS[meter].product, payerOf(subject), mine);
      const key = [row.day, row.product, row.agentId ?? "", row.source ?? ""].join("\n");
      const sum = rows.get(key) ?? row;
      sum.cost += cost;
      rows.set(key, sum);
    }
    const bill: CloudflareBill = {
      plan: WORKERS_PAID_MONTHLY_USD,
      rows: [...rows.values()].filter(({ cost }) => cost !== 0),
    };
    const readAt = this.readAt();
    if (readAt !== undefined) {
      bill.readAt = readAt;
    }
    const problems = [...this.#reads().values()].flatMap(({ problem }) => problem ?? []);
    if (problems.length > 0) {
      const grouped = Map.groupBy(problems, (one) => one.slice(one.indexOf(": ") + 2));
      bill.problem = Array.from(
        grouped,
        ([reason, failures]) =>
          `${failures.map((one) => one.slice(0, one.indexOf(": "))).join(", ")}: ${reason}`,
      ).join("; ");
    }
    return bill;
  }

  #shares(month: string, builds: BuildMinutes): Array<Share> {
    const readings = this.#sql
      .exec<{ day: string; meter: string; subject: string; quantity: number }>(
        "SELECT day, meter, subject, quantity FROM cloudflare_usage WHERE day >= ? AND day <= ? ORDER BY day",
        `${month}-01`,
        `${month}-31`,
      )
      .toArray()
      .flatMap(({ day, meter, subject, quantity }) =>
        isMeterName(meter) ? [{ day, meter, subject, quantity }] : [],
      );
    return [...Map.groupBy(readings, ({ meter }) => meter)].flatMap(([meter, ofMeter]) => {
      const days = Map.groupBy(ofMeter, ({ day }) => day);
      const used = new Map(
        Array.from(days, ([day, ofDay]) => [
          day,
          ofDay.reduce((sum, { quantity }) => sum + quantity, 0),
        ]),
      );
      return dayCharges(METERS[meter], month, used).flatMap(({ day, charge }) => {
        const total = used.get(day) ?? 0;
        const ofDay = days.get(day) ?? [];
        const split = meter === "buildMinutes" ? byPusher(ofDay, builds.get(day)) : ofDay;
        return total === 0
          ? [{ day, meter, subject: "", cost: charge }]
          : split.map(({ subject, quantity }) => ({
              day,
              meter,
              subject,
              cost: (charge * quantity) / total,
            }));
      });
    });
  }

  jump(day: string, alerts?: CostAlerts): Jump | undefined {
    const before = utcDay(Date.parse(day) - JUMP_BASELINE_DAYS * DAY_MS);
    return jumpOf(day, this.dayCosts(before, day), alerts, this.missing());
  }

  missing(): Array<string> {
    return [...this.#reads()]
      .flatMap(([dataset, { problem }]) => (problem === null ? [] : [dataset]))
      .toSorted();
  }

  /** Each day's cost by product at list price, before what the plan includes. */
  dayCosts(from: string, to: string): Map<string, Map<Meter["product"], number>> {
    const costs = new Map<string, Map<Meter["product"], number>>();
    for (const { day: on, meter, quantity } of this.#daily(from, to)) {
      const products = costs.get(on) ?? new Map<Meter["product"], number>();
      const { product } = METERS[meter];
      products.set(product, (products.get(product) ?? 0) + dayCost(METERS[meter], quantity, on));
      costs.set(on, products);
    }
    return costs;
  }

  #daily(from: string, to: string): Array<{ day: string; meter: MeterName; quantity: number }> {
    return this.#sql
      .exec<{ day: string; meter: string; quantity: number }>(
        "SELECT day, meter, SUM(quantity) AS quantity FROM cloudflare_usage WHERE day >= ? AND day <= ? GROUP BY day, meter",
        from,
        to,
      )
      .toArray()
      .flatMap(({ day, meter, quantity }) =>
        isMeterName(meter) ? [{ day, meter, quantity }] : [],
      );
  }

  /** What the month of `day` is charged so far, after what the plan includes, and what it comes to if the rest of
   * the month goes as the last week did. */
  pace(day: string): Pace {
    const month = day.slice(0, 7);
    const from = utcDay(Date.parse(day) - (PACE_DAYS - 1) * DAY_MS);
    return paceOf(day, this.#daily(from < `${month}-01` ? from : `${month}-01`, day));
  }

  /** Storage at the end of `day` against a week before, and what the difference costs a month at list price. */
  storageGrowth(day: string): StorageGrowth {
    const before = utcDay(Date.parse(day) - STORAGE_GROWTH_DAYS * DAY_MS);
    const levels = this.#daily(before, day).filter(({ meter }) => METERS[meter].isLevel === true);
    const at = (on: string) => levels.filter((one) => one.day === on);
    const then = new Map(at(before).map(({ meter, quantity }) => [meter, quantity]));
    let gb = 0;
    let monthly = 0;
    for (const { meter, quantity } of at(day)) {
      const added = quantity - (then.get(meter) ?? 0);
      gb += added;
      monthly += added * METERS[meter].price;
    }
    return { days: STORAGE_GROWTH_DAYS, gb, monthly };
  }

  dearest(day: string, count: number): Array<{ payer: Payer; cost: number }> {
    const payerOf = this.resources.payers();
    const costs = new Map<string, { payer: Payer; cost: number }>();
    for (const { meter, subject, quantity } of this.#sql
      .exec<{ meter: string; subject: string; quantity: number }>(
        "SELECT meter, subject, quantity FROM cloudflare_usage WHERE day = ? AND subject != ''",
        day,
      )
      .toArray()) {
      if (isMeterName(meter)) {
        const payer = payerOf(subject);
        const key = payer.agentId ?? payer.source ?? "";
        const { cost } = costs.get(key) ?? { cost: 0 };
        costs.set(key, { payer, cost: cost + dayCost(METERS[meter], quantity, day) });
      }
    }
    return [...costs.values()].toSorted((a, b) => b.cost - a.cost).slice(0, count);
  }

  spentByAgent(buildsIn: (month: string) => BuildMinutes): Map<string, number> {
    const payerOf = this.resources.payers();
    const spent = new Map<string, number>();
    for (const month of this.months().months) {
      for (const { subject, cost } of this.#shares(month, buildsIn(month))) {
        const { agentId } = payerOf(subject);
        if (agentId !== undefined) {
          spent.set(agentId, (spent.get(agentId) ?? 0) + cost);
        }
      }
    }
    return spent;
  }

  #keep(meters: ReadonlyArray<MeterName>, start: string, end: string, found: Array<Reading>): void {
    this.#version += 1;
    const totals = new Map<string, Reading>();
    for (const reading of found) {
      const key = usageKey(reading);
      const total = totals.get(key);
      totals.set(
        key,
        total === undefined ? reading : { ...total, quantity: total.quantity + reading.quantity },
      );
    }
    const kept = this.#sql
      .exec<{ day: string; meter: string; subject: string; quantity: number }>(
        `SELECT day, meter, subject, quantity FROM cloudflare_usage
         WHERE meter IN (${meters.map(() => "?").join(", ")}) AND day >= ? AND day <= ?`,
        ...meters,
        start,
        end,
      )
      .toArray();
    for (const row of kept) {
      const key = usageKey(row);
      const total = totals.get(key);
      if (total === undefined) {
        this.#sql.exec(
          "DELETE FROM cloudflare_usage WHERE day = ? AND meter = ? AND subject = ?",
          row.day,
          row.meter,
          row.subject,
        );
      } else if (total.quantity === row.quantity) {
        totals.delete(key);
      }
    }
    for (const { day, meter, subject, quantity } of totals.values()) {
      this.#sql.exec(
        `INSERT INTO cloudflare_usage (day, meter, subject, quantity) VALUES (?, ?, ?, ?)
         ON CONFLICT (day, meter, subject) DO UPDATE SET quantity = excluded.quantity`,
        day,
        meter,
        subject,
        quantity,
      );
    }
  }

  #name(rows: ReadonlyArray<JsonObject>, known: Map<string, string>): void {
    for (const row of rows) {
      const dimensions = part(row, "dimensions");
      const id = text(dimensions["objectId"]);
      const name = text(dimensions["name"]);
      if (id !== "" && name !== "" && known.get(id) !== name) {
        known.set(id, name);
        this.#sql.exec(
          "INSERT OR REPLACE INTO cloudflare_objects (object_id, name) VALUES (?, ?)",
          id,
          name,
        );
      }
    }
  }

  #names(): Map<string, string> {
    return new Map(
      this.#sql
        .exec<{ object_id: string; name: string }>("SELECT object_id, name FROM cloudflare_objects")
        .toArray()
        .map((row) => [row.object_id, row.name]),
    );
  }

  #reads(): Map<string, ReadRow> {
    return new Map(
      this.#sql
        .exec<ReadRow>("SELECT * FROM cloudflare_reads")
        .toArray()
        .map((row) => [row.dataset, row]),
    );
  }
}

async function readWindow(
  ask: (query: AnalyticsQuery) => Promise<JsonObject>,
  dataset: Dataset,
  account: string,
  start: string,
  end: string,
): Promise<Array<JsonObject>> {
  const rows = answerRows(await ask(datasetQuery(dataset, account, start, end)), dataset.field);
  if (rows.length < LIMIT) {
    return rows;
  }
  const span = daysBetween(start, end);
  if (span === 0) {
    return readDay(ask, dataset, account, start, {
      from: `${start}T00:00:00Z`,
      to: `${dayAfter(start)}T00:00:00Z`,
    });
  }
  const middle = utcDay(Date.parse(start) + Math.floor(span / 2) * DAY_MS);
  return [
    ...(await readWindow(ask, dataset, account, start, middle)),
    ...(await readWindow(ask, dataset, account, dayAfter(middle), end)),
  ];
}

// agent-default (not a user rule): 2026-12-31 — the shortest part of a day a full answer is split into.
const SHORTEST_WINDOW_MS = 60_000;

async function readDay(
  ask: (query: AnalyticsQuery) => Promise<JsonObject>,
  dataset: Dataset,
  account: string,
  day: string,
  window: TimeWindow,
): Promise<Array<JsonObject>> {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const isWholeDay = to - from === DAY_MS;
  if (dataset.meters.some((meter) => METERS[meter].isLevel === true)) {
    throw new Error(`more than ${LIMIT} rows on ${day}`);
  }
  const rows = isWholeDay
    ? undefined
    : answerRows(await ask(datasetQuery(dataset, account, day, day, window)), dataset.field);
  if (rows !== undefined && rows.length < LIMIT) {
    return rows;
  }
  if (to - from <= SHORTEST_WINDOW_MS) {
    throw new Error(`more than ${LIMIT} rows from ${window.from} to ${window.to}`);
  }
  const middle = new Date(from + Math.floor((to - from) / 2)).toISOString();
  return [
    ...(await readDay(ask, dataset, account, day, { from: window.from, to: middle })),
    ...(await readDay(ask, dataset, account, day, { from: middle, to: window.to })),
  ];
}

function rowOf(
  day: string,
  product: Meter["product"],
  { agentId, source, isCopy }: Payer,
  mine: ReadonlySet<string>,
): CloudflareRow {
  const isMine = agentId !== undefined && mine.has(agentId);
  const whose =
    source ?? (agentId === undefined ? (product === "builds" ? "builds" : undefined) : "members");
  const containers = isCopy
    ? "testCopies"
    : agentId !== undefined
      ? "sandboxes"
      : source?.startsWith("job:")
        ? "jobs"
        : "containers";
  return {
    day,
    product: product === "containers" ? containers : product,
    ...(isMine ? { agentId } : whose !== undefined && { source: whose }),
    cost: 0,
  };
}

// agent-default (not a user rule): 2026-12-26 — days a product's usual cost is the median of.
const JUMP_BASELINE_DAYS = 7;

const NAMES = new Map([
  ["containers", "Containers"],
  ["durableObjects", "Durable Objects"],
  ["workers", "Workers"],
  ["r2", "R2"],
  ["d1", "D1"],
  ["builds", "Workers Builds"],
]);

const money = (value: number) => `$${value.toFixed(2)}`;

function median(values: Array<number>): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length === 0
    ? 0
    : sorted.length % 2 === 1
      ? (sorted[middle] ?? 0)
      : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export type Jump = { text: string; jumped: boolean };

export function jumpOf(
  day: string,
  costs: ReadonlyMap<string, ReadonlyMap<string, number>>,
  { times, least, day: dear }: CostAlerts = USUAL_ALERTS,
  missing: ReadonlyArray<string> = [],
): Jump | undefined {
  const today = costs.get(day) ?? new Map<string, number>();
  const earlier = [...costs].flatMap(([on, products]) => (on < day ? [products] : []));
  const lines = [...today].flatMap(([product, cost]) => {
    const usual = median(
      Array.from({ length: JUMP_BASELINE_DAYS }, (_, index) => earlier[index]?.get(product) ?? 0),
    );
    return cost > 0 && cost >= least && cost >= times * usual ? [{ product, cost, usual }] : [];
  });
  const total = [...today.values()].reduce((sum, cost) => sum + cost, 0);
  if (lines.length === 0 && total < dear) {
    return undefined;
  }
  const parts = lines
    .toSorted((a, b) => b.cost - a.cost)
    .map(
      ({ product, cost, usual }) =>
        `${NAMES.get(product) ?? product} ${money(cost)} (usually ${money(usual)} a day)`,
    );
  const text =
    parts.length === 0
      ? `Cloudflare cost ${money(total)} on ${day} at list price, as much as on the days before.`
      : `Cloudflare cost ${money(total)} on ${day} at list price: ${parts.join(", ")}.`;
  const unread =
    missing.length === 0
      ? ""
      : ` Not counted, as Cloudflare's analytics for them could not be read: ${missing.join(", ")}.`;
  return { text: text + unread, jumped: parts.length > 0 };
}

export function investigationTask(of: {
  text: string;
  measures?: string;
  day: string;
  account: string;
  usage: string;
  dearest: ReadonlyArray<{ name: string; cost: number }>;
  mayFix: boolean;
}): string {
  const dearest =
    of.dearest.length === 0
      ? "Nothing stands out that day."
      : `What cost the most that day: ${of.dearest.map(({ name, cost }) => `${name} ${money(cost)}`).join(", ")}.`;
  return `Your owner's Cloudflare costs crossed a line, and they asked for an agent to find out why. ${of.text}

${dearest} The Cost page (${of.usage}) shows the month's bill by day, product, project and agent. Costs above are at list price, before what the Workers Paid plan includes; those on the page are what it charges after that.${
    of.measures === undefined
      ? ""
      : `

How the day measures up:
${of.measures}

An agent-hour is an hour in which an agent did anything. Idle sandboxes were up with nothing running and no turn of their agent; sandbox_events in sessions_sql has their idleUsd and idleMs.`
  }

Find out what is causing it, using Cloudflare's GraphQL analytics for account ${of.account} at https://api.cloudflare.com/client/v4/graphql. Send them without an Authorization header: your owner's read-only analytics key is added on the way out. Group the product's dataset by whatever pins it down: script, bucket, database, container instance (a container's instance has the id of the Durable Object that runs it, and Durable Objects' names are agent ids or <owner>:<job>), and by hour. Then find the code, job, repository or agent behind it. src/cloudflare-costs.ts in cloud-agents lists the datasets and prices it uses.

${of.mayFix ? FIX_COSTS : REPORT_COSTS}

Report what caused it, what it costs a day and a month${of.mayFix ? ", what you changed and released," : ""} and what is left for your owner.`;
}

function daysInMonth(day: string): number {
  const [year = 0, month = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayCost(meter: Meter, quantity: number, day: string): number {
  return meter.isLevel === true
    ? (quantity * meter.price) / daysInMonth(day)
    : quantity * meter.price;
}

function dayCharges(
  meter: Meter,
  month: string,
  used: ReadonlyMap<string, number>,
): Array<{ day: string; charge: number }> {
  const length = daysInMonth(`${month}-01`);
  const last = [...used.keys()].toSorted().at(-1);
  const charges: Array<{ day: string; charge: number }> = [];
  let sum = 0;
  let before = 0;
  for (let date = 1; date <= length; date += 1) {
    const day = `${month}-${String(date).padStart(2, "0")}`;
    if (last === undefined || day > last) {
      break;
    }
    sum += used.get(day) ?? 0;
    const after =
      meter.isLevel === true
        ? (Math.max(0, sum - meter.included * date) * meter.price) / length
        : Math.max(0, sum - meter.included) * meter.price;
    charges.push({ day, charge: after - before });
    before = after;
  }
  return charges;
}

function byPusher(
  readings: ReadonlyArray<Omit<Reading, "day" | "meter">>,
  minutes: ReadonlyMap<string, number> | undefined,
): Array<Omit<Reading, "day" | "meter">> {
  const total = readings.reduce((sum, { quantity }) => sum + quantity, 0);
  const { parts, rest } = splitBy(total, minutes);
  return [
    ...parts.map(({ agentId, quantity }) => ({ subject: `agent:${agentId}`, quantity })),
    { subject: "", quantity: rest },
  ];
}

export type MonthsRead = { months: Array<string>; since: string | undefined };

export type Split = { parts: Array<{ agentId: string; quantity: number }>; rest: number };

export function splitBy(total: number, known: ReadonlyMap<string, number> | undefined): Split {
  const sum = [...(known?.values() ?? [])].reduce((all, one) => all + one, 0);
  const scale = sum > total ? total / sum : 1;
  return {
    parts: Array.from(known ?? [], ([agentId, quantity]) => ({
      agentId,
      quantity: quantity * scale,
    })),
    rest: Math.max(0, total - sum),
  };
}

export type Pace = { month: string; spent: number; projected: number };

export type StorageGrowth = { days: number; gb: number; monthly: number };

// agent-default (not a user rule): 2027-01-02 — the days whose average use is taken for the rest of the month.
const PACE_DAYS = 7;
// agent-default (not a user rule): 2027-01-02 — the days over which storage growth is measured.
const STORAGE_GROWTH_DAYS = 7;

// A level, such as GB stored, goes on growing or shrinking as it did from the first to the last day it was read.
function levelTrend(levels: ReadonlyMap<string, number>): (day: string) => number {
  const days = [...levels.keys()].toSorted();
  const first = days[0];
  const last = days.at(-1);
  if (first === undefined || last === undefined) {
    return () => 0;
  }
  const end = levels.get(last) ?? 0;
  const span = daysBetween(first, last);
  const slope = span === 0 ? 0 : (end - (levels.get(first) ?? 0)) / span;
  return (day) => Math.max(0, end + slope * daysBetween(last, day));
}

export function paceOf(
  day: string,
  daily: ReadonlyArray<{ day: string; meter: MeterName; quantity: number }>,
): Pace {
  const month = day.slice(0, 7);
  const length = daysInMonth(day);
  const date = Number(day.slice(8, 10));
  const from = utcDay(Date.parse(day) - (PACE_DAYS - 1) * DAY_MS);
  const charged = (meter: Meter, used: ReadonlyMap<string, number>) =>
    dayCharges(meter, month, used).reduce((sum, { charge }) => sum + charge, 0);
  let spent = 0;
  let projected = 0;
  for (const [name, readings] of Map.groupBy(daily, ({ meter }) => meter)) {
    const meter = METERS[name];
    const used = new Map<string, number>();
    for (const { day: on, quantity } of readings) {
      if (on.startsWith(month) && on <= day) {
        used.set(on, (used.get(on) ?? 0) + quantity);
      }
    }
    const recent = readings.filter(({ day: on }) => on >= from && on <= day);
    const levels = new Map<string, number>();
    for (const { day: on, quantity } of recent) {
      levels.set(on, (levels.get(on) ?? 0) + quantity);
    }
    const ahead = new Map(used);
    const at = levelTrend(levels);
    const usual = recent.reduce((sum, { quantity }) => sum + quantity, 0) / PACE_DAYS;
    for (let next = date + 1; next <= length; next += 1) {
      const on = `${month}-${String(next).padStart(2, "0")}`;
      ahead.set(on, meter.isLevel === true ? at(on) : usual);
    }
    spent += charged(meter, used);
    projected += charged(meter, ahead);
  }
  return {
    month,
    spent: spent + WORKERS_PAID_MONTHLY_USD,
    projected: projected + WORKERS_PAID_MONTHLY_USD,
  };
}
