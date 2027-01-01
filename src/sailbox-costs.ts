import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse";
import type { Sql } from "./sql";
import type { Bills } from "./bills";

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

export type SailUsage = {
  runningSeconds: number;
  cpuSeconds: number;
  memoryGiBSeconds: number;
  diskGiBSeconds: number;
  cpuUsd: number;
  memoryUsd: number;
  diskUsd: number;
};

type Spend = { key: string; nanos: number; usage?: SailUsage };

function quantity(value: JsonObject[string] | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function usage(group: JsonObject, rates: unknown): SailUsage | undefined {
  if (!isJsonObject(rates)) {
    return;
  }
  const {
    running_seconds: runningSeconds,
    vcpu_seconds: cpuSeconds,
    memory_gib_seconds: memoryGiBSeconds,
    state_disk_gib_seconds: diskGiBSeconds,
  } = group;
  const {
    vcpu_hour_usd_nanos: cpu,
    memory_gib_hour_usd_nanos: memory,
    state_disk_gib_hour_usd_nanos: disk,
  } = rates;
  if (
    !quantity(runningSeconds) ||
    !quantity(cpuSeconds) ||
    !quantity(memoryGiBSeconds) ||
    !quantity(diskGiBSeconds) ||
    !quantity(cpu) ||
    !quantity(memory) ||
    !quantity(disk)
  ) {
    return;
  }
  return {
    runningSeconds,
    cpuSeconds,
    memoryGiBSeconds,
    diskGiBSeconds,
    cpuUsd: (cpuSeconds * cpu) / 3600 / 1e9,
    memoryUsd: (memoryGiBSeconds * memory) / 3600 / 1e9,
    diskUsd: (diskGiBSeconds * disk) / 3600 / 1e9,
  };
}

/** https://docs.sailresearch.com/api-reference/usage/get-sailbox-spend */
export async function sailboxGroups(
  key: string,
  app: string,
  by: "name" | "day",
  from: number,
  to: number,
  send: typeof fetch,
): Promise<Array<Spend>> {
  const params = new URLSearchParams({
    app_id: app,
    group_by: by,
    from: iso(from),
    to: iso(to),
    include_totals: "false",
  });
  const found: Array<Spend> = [];
  const cursors = new Set<string>();
  for (;;) {
    const response = await send(
      `https://sailbox-api.sailresearch.com/v1/sailboxes/spend?${params}`,
      { headers: { Authorization: `Bearer ${key}` }, redirect: "manual" },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Sailbox spend: HTTP ${response.status}`);
    }
    const page: unknown = await response.json();
    if (
      !isJsonObject(page) ||
      page["group_by"] !== by ||
      page["pricing_configured"] !== true ||
      typeof page["has_more"] !== "boolean" ||
      !Array.isArray(page["groups"])
    ) {
      throw new Error("Incomplete Sailbox spend");
    }
    let cursor: string | undefined;
    for (const group of page["groups"]) {
      if (
        !isJsonObject(group) ||
        typeof group["key"] !== "string" ||
        typeof group["cost_usd_nanos"] !== "number" ||
        !Number.isSafeInteger(group["cost_usd_nanos"]) ||
        group["cost_usd_nanos"] < 0
      ) {
        throw new Error("Invalid Sailbox cost");
      }
      cursor = group["key"];
      const id = by === "day" ? group["start_at"] : group["name"];
      if (typeof id !== "string" || (by === "day" && !Number.isFinite(Date.parse(id)))) {
        throw new Error("Invalid Sailbox spend group");
      }
      found.push({
        key: by === "day" ? iso(Date.parse(id)).slice(0, 10) : id,
        nanos: group["cost_usd_nanos"],
        usage: usage(group, page["rates"]),
      });
    }
    if (!page["has_more"]) {
      return found;
    }
    if (cursor === undefined || cursors.has(cursor)) {
      throw new Error("Incomplete Sailbox spend pages");
    }
    cursors.add(cursor);
    params.set("starting_after", cursor);
  }
}

export class SailboxLedger {
  readonly #sql: Sql;
  readonly #reading = new Map<string, Promise<void>>();
  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS sailbox_days(owner TEXT NOT NULL, day TEXT NOT NULL, app TEXT NOT NULL, nanos INTEGER NOT NULL, charges TEXT NOT NULL, PRIMARY KEY(owner,day))",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS sailbox_reads(owner TEXT NOT NULL, month TEXT NOT NULL, read_at INTEGER NOT NULL, PRIMARY KEY(owner,month))",
    );
  }
  async bill(
    owner: string,
    month: string,
    now: number,
    stale: number,
    isKept: boolean,
    key: string,
    appId: (key: string) => Promise<string>,
    send: typeof fetch = fetch,
  ) {
    const agents = this.#sql
      .exec<{ id: string; created_at: number }>(
        "SELECT id,created_at FROM agents WHERE owner=? AND (sandbox_provider='sailbox' OR sandbox_trial='sailbox') ORDER BY created_at",
        owner,
      )
      .toArray();
    const first = agents[0];
    const months: Array<string> = [];
    if (first === undefined) {
      return { months };
    }
    const date = new Date(first.created_at);
    date.setUTCDate(1);
    date.setUTCHours(0, 0, 0, 0);
    while (date.getTime() <= now) {
      months.push(date.toISOString().slice(0, 7));
      date.setUTCMonth(date.getUTCMonth() + 1);
    }
    if (!months.includes(month)) {
      return { months };
    }
    let readAt = this.#sql
      .exec<{ read_at: number }>(
        "SELECT read_at FROM sailbox_reads WHERE owner=? AND month=?",
        owner,
        month,
      )
      .toArray()[0]?.read_at;
    const old = readAt === undefined || now - readAt >= stale;
    let failed = false;
    if (old && !isKept) {
      const scope = `${owner}:${month}`;
      const read =
        this.#reading.get(scope) ??
        this.#refresh(
          owner,
          month,
          now,
          key,
          appId,
          new Set(agents.map((a) => a.id)),
          send,
        ).finally(() => this.#reading.delete(scope));
      this.#reading.set(scope, read);
      try {
        await read;
        readAt = now;
      } catch {
        failed = true;
      }
    }
    const rows = this.#sql
      .exec<{ day: string; agentId: string; cost: number }>(
        `SELECT day,j.key AS agentId,j.value/1e9 AS cost FROM sailbox_days,json_each(charges) j WHERE owner=? AND day BETWEEN ? AND ?`,
        owner,
        `${month}-01`,
        `${month}-31`,
      )
      .toArray();
    const sailbox: NonNullable<Bills["sailbox"]> = {
      rows,
      ...(readAt !== undefined && { readAt }),
      ...(failed && { failed: true }),
    };
    return { months, sailbox, isOld: old && isKept };
  }
  async #refresh(
    owner: string,
    month: string,
    now: number,
    key: string,
    appId: (key: string) => Promise<string>,
    mine: Set<string>,
    send: typeof fetch,
  ) {
    const from = Date.parse(`${month}-01`);
    const next = new Date(from);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const to = Math.min(next.getTime(), Math.floor(now / 60_000) * 60_000);
    const app = await appId(key);
    if (!app) {
      throw new Error("Missing Sailbox app");
    }
    const attributionKey = `including-trials:${app}`;
    const days = to > from ? await sailboxGroups(key, app, "day", from, to, send) : [];
    const previous = new Map(
      this.#sql
        .exec<{ day: string; app: string; nanos: number }>(
          "SELECT day,app,nanos FROM sailbox_days WHERE owner=? AND day BETWEEN ? AND ?",
          owner,
          `${month}-01`,
          `${month}-31`,
        )
        .toArray()
        .map((row) => [row.day, row]),
    );
    const due: Array<{ day: string; start: number; nanos: number }> = [];
    for (const { key: day, nanos } of days) {
      const start = Date.parse(day);
      if (start < from || start >= to) {
        throw new Error("Unexpected Sailbox spend day");
      }
      const kept = previous.get(day);
      previous.delete(day);
      if (kept?.app === attributionKey && kept.nanos === nanos) {
        continue;
      }
      due.push({ day, start, nanos });
    }
    const changed: Array<{ day: string; nanos: number; charges: string }> = [];
    // agent-default (not a user rule): 2027-01-01 — concurrent daily Sailbox usage reads during refresh.
    const concurrency = Math.min(6, due.length);
    const queue = [...due];
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          const { day, start, nanos } = next;
          const charges = new Map<string, number>();
          for (const { key: id, nanos: cost } of await sailboxGroups(
            key,
            app,
            "name",
            start,
            Math.min(start + DAY, to),
            send,
          )) {
            if (mine.has(id)) {
              charges.set(id, (charges.get(id) ?? 0) + cost);
            }
          }
          changed.push({ day, nanos, charges: JSON.stringify(Object.fromEntries(charges)) });
        }
      }),
    );
    for (const day of previous.keys()) {
      this.#sql.exec("DELETE FROM sailbox_days WHERE owner=? AND day=?", owner, day);
    }
    for (const { day, nanos, charges } of changed) {
      this.#sql.exec(
        "INSERT OR REPLACE INTO sailbox_days VALUES (?,?,?,?,?)",
        owner,
        day,
        attributionKey,
        nanos,
        charges,
      );
    }
    this.#sql.exec("INSERT OR REPLACE INTO sailbox_reads VALUES (?,?,?)", owner, month, now);
  }
}
