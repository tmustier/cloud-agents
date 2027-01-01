import type { JsonObject } from "@earendil-works/pi-durable";
import type { CostSource } from "./cost-sources";
import { isJsonObject } from "./parse";
import type { Sql } from "./sql";
import { isTestCopyName } from "./test-copy";

/** The `result` of a `GET` below the account in Cloudflare's API, and how many there are of a list. */
export type ReadCloudflare = (
  path: string,
) => Promise<{ result: JsonObject[string]; total: number | undefined }>;

/** Whom a reading is for: one agent, by its sandbox or its test copy, or what no agent had. */
export type Payer = { agentId?: string; source?: CostSource; isCopy?: true };

const PAGE = 100;

const text = (value: JsonObject[string] | undefined): string =>
  typeof value === "string" ? value : "";
const objects = (value: JsonObject[string]): Array<JsonObject> =>
  Array.isArray(value) ? value.filter(isJsonObject) : [];

/** Which Worker each database, bucket and namespace of the account belongs to, also once that Worker is deleted. */
export class CloudflareResources {
  readonly #sql: Sql;
  #version = 0;

  get version(): number {
    return this.#version;
  }

  constructor(sql: Sql) {
    this.#sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS cloudflare_owned (
      resource TEXT PRIMARY KEY, worker TEXT NOT NULL) WITHOUT ROWID`);
    sql.exec(`CREATE TABLE IF NOT EXISTS cloudflare_workers (
      worker TEXT PRIMARY KEY, modified TEXT, agent_id TEXT, deployed_at INTEGER) WITHOUT ROWID`);
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(cloudflare_workers)").toArray();
    if (!columns.some(({ name }) => name === "deployed_at")) {
      sql.exec("ALTER TABLE cloudflare_workers ADD COLUMN deployed_at INTEGER");
    }
  }

  own(resource: string, worker: string): void {
    this.#sql.exec(
      `INSERT INTO cloudflare_owned (resource, worker) VALUES (?, ?)
       ON CONFLICT (resource) DO UPDATE SET worker = excluded.worker WHERE worker != excluded.worker`,
      resource,
      worker,
    );
    this.#version += 1;
  }

  /** Notes who deployed a test copy, whose cost is then that agent's. */
  noteDeploy(agentId: string, worker: string, now = Date.now()): void {
    this.#sql.exec(
      `INSERT INTO cloudflare_workers (worker, agent_id, deployed_at) VALUES (?, ?, ?)
       ON CONFLICT (worker) DO UPDATE SET agent_id = excluded.agent_id, deployed_at = excluded.deployed_at`,
      worker,
      agentId,
      now,
    );
    this.#version += 1;
  }

  /** Who deployed `worker`, and when, if recorded. */
  deployerOf(worker: string): { agentId: string; deployedAt: number | null } | undefined {
    const row = this.#sql
      .exec<{ agent_id: string | null; deployed_at: number | null }>(
        "SELECT agent_id, deployed_at FROM cloudflare_workers WHERE worker = ?",
        worker,
      )
      .toArray()[0];
    if (row === undefined || row.agent_id === null || row.agent_id === "") {
      return undefined;
    }
    return { agentId: row.agent_id, deployedAt: row.deployed_at };
  }

  async readNamespaces(read: ReadCloudflare): Promise<void> {
    for (let page = 1, seen = 0; ; page += 1) {
      const { result, total = 0 } = await read(
        `workers/durable_objects/namespaces?per_page=${PAGE}&page=${page}`,
      );
      const namespaces = objects(result);
      for (const namespace of namespaces) {
        if (text(namespace["id"]) !== "" && text(namespace["script"]) !== "") {
          this.own(`namespace:${text(namespace["id"])}`, text(namespace["script"]));
        }
      }
      seen += namespaces.length;
      if (namespaces.length === 0 || seen >= total) {
        return;
      }
    }
  }

  /**
   * Reads what each Worker that changed since is bound to. Of several that use a database or bucket, it belongs to the
   * one bound to the most.
   */
  async readWorkers(read: ReadCloudflare): Promise<void> {
    const kept = new Map(
      this.#sql
        .exec<{ worker: string; modified: string | null }>(
          "SELECT worker, modified FROM cloudflare_workers",
        )
        .toArray()
        .map(({ worker, modified }) => [worker, modified]),
    );
    const workers = objects((await read("workers/scripts")).result)
      .map((script) => ({ worker: text(script["id"]), modified: text(script["modified_on"]) }))
      .filter(({ worker }) => worker !== "" && !isTestCopyName(worker));
    if (workers.every(({ worker, modified }) => kept.get(worker) === modified)) {
      return;
    }
    const bound = await Promise.all(
      workers.map(async ({ worker }) => {
        const { result } = await read(`workers/scripts/${encodeURIComponent(worker)}/settings`);
        const bindings = isJsonObject(result) ? objects(result["bindings"] ?? []) : [];
        const resources = bindings.flatMap((binding) => {
          const id = text(binding["type"] === "d1" ? binding["id"] : binding["bucket_name"]);
          return id === "" ? [] : [binding["type"] === "d1" ? `d1:${id}` : `r2:${id}`];
        });
        return { worker, resources };
      }),
    );
    for (const { worker, resources } of bound.toSorted(
      (a, b) => a.resources.length - b.resources.length || b.worker.localeCompare(a.worker),
    )) {
      for (const resource of resources) {
        this.own(resource, worker);
      }
    }
    for (const { worker, modified } of workers) {
      this.#sql.exec(
        `INSERT INTO cloudflare_workers (worker, modified) VALUES (?, ?)
         ON CONFLICT (worker) DO UPDATE SET modified = excluded.modified`,
        worker,
        modified,
      );
    }
  }

  workerOf(): (resource: string) => string | undefined {
    const owned = new Map(
      this.#sql
        .exec<{ resource: string; worker: string }>("SELECT resource, worker FROM cloudflare_owned")
        .toArray()
        .map(({ resource, worker }) => [resource, worker]),
    );
    return (resource) => owned.get(resource);
  }

  /** Says whom a reading's subject is for. */
  payers(): (subject: string) => Payer {
    const workerOf = this.workerOf();
    const deployers = new Map(
      this.#sql
        .exec<{ worker: string; agent_id: string }>(
          "SELECT worker, agent_id FROM cloudflare_workers WHERE agent_id IS NOT NULL",
        )
        .toArray()
        .map((row) => [row.worker, row.agent_id]),
    );
    return (subject) => {
      const [, kind = "", name = ""] = /^(\w+):(.+)$/.exec(subject) ?? [];
      if (kind === "" || kind === "job") {
        return subject === "" ? {} : { source: subject };
      }
      if (kind === "agent") {
        return { agentId: name };
      }
      const worker = kind === "worker" ? name : workerOf(subject);
      if (worker === undefined) {
        return { source: kind === "namespace" ? "gone" : subject };
      }
      if (!isTestCopyName(worker)) {
        return { source: `worker:${worker}` };
      }
      const agentId = deployers.get(worker);
      return { source: "copies", isCopy: true, ...(agentId !== undefined && { agentId }) };
    };
  }
}
