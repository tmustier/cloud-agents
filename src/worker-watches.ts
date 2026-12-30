import { watchFilter } from "./sql";
import type { Sql } from "./sql";
import { deliverToAll } from "./watch-delivery";
import { workerIssuesUrl } from "./worker-watch";
import type { WorkerIssue } from "./worker-watch";

/** Who is woken when a Worker of the owner's Cloudflare account fails. */
export class WorkerWatches {
  readonly #changed: ((id: string) => void) | undefined;
  readonly #sql: Sql;
  readonly #hear: (agentId: string, id: string, text: string) => Promise<void>;

  constructor(
    sql: Sql,
    hear: (agentId: string, id: string, text: string) => Promise<void>,
    changed?: (id: string) => void,
  ) {
    this.#changed = changed;
    this.#sql = sql;
    this.#hear = hear;
    sql.exec(`CREATE TABLE IF NOT EXISTS worker_watches (
      agent_id TEXT NOT NULL, worker TEXT NOT NULL, PRIMARY KEY (agent_id, worker))`);
  }

  add(agentId: string, worker: string): void {
    this.#sql.exec(
      "INSERT OR IGNORE INTO worker_watches (agent_id, worker) VALUES (?, ?)",
      agentId,
      worker,
    );
    this.#changed?.(agentId);
  }

  all(
    agents?: string | ReadonlyArray<string>,
  ): Array<{ agentId: string; worker: string; url: string }> {
    const { where, values } = watchFilter(agents);
    return this.#sql
      .exec<{ agent_id: string; worker: string }>(
        `SELECT * FROM worker_watches ${where} ORDER BY rowid`,
        ...values,
      )
      .toArray()
      .map(({ agent_id: agentId, worker }) => ({ agentId, worker, url: workerIssuesUrl(worker) }));
  }

  /** Ends the agent's watch of `url`, or all of them. */
  remove(agentId: string, url?: string): Array<{ url: string }> {
    const ended = this.all(agentId).filter((watch) => url === undefined || watch.url === url);
    for (const { worker } of ended) {
      this.#sql.exec(
        "DELETE FROM worker_watches WHERE agent_id = ? AND worker = ?",
        agentId,
        worker,
      );
    }
    if (ended.length > 0) {
      this.#changed?.(agentId);
    }
    return ended;
  }

  async tell({ id, workers, text }: WorkerIssue): Promise<void> {
    const agents = new Set(
      this.all()
        .filter(({ worker }) => workers.includes(worker))
        .map(({ agentId }) => agentId),
    );
    await deliverToAll(agents, (agentId) => this.#hear(agentId, `cloudflare:${id}`, text));
  }
}
