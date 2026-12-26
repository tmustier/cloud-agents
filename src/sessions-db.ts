import { DurableObject, exports } from "cloudflare:workers";
import { controlNameForOwner } from "./auth";
import { formatError } from "./parse";
import { MAX_ROWS } from "./session-query";
import { SessionStore } from "./sessions";
import type { QueryResult } from "./session-query";

// agent-default (not a user rule): 2026-12-26 — agents whose transcripts are copied at once.
const PARALLEL = 8;

const ROLLBACK = new Error("Every query is rolled back");

/**
 * Each owner's queryable copy of their agents' transcripts. A query first copies what the agents said since the last
 * one, from each agent that did something since, then runs in a transaction that is always rolled back.
 */
export class Sessions extends DurableObject<Env> {
  readonly #store: SessionStore;
  #copying: Promise<Array<string>> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#store = new SessionStore(ctx.storage.sql);
  }

  async query(owner: string, query: string): Promise<QueryResult & { notCopied: Array<string> }> {
    this.#copying ??= this.#copy(owner).finally(() => {
      this.#copying = undefined;
    });
    const notCopied = await this.#copying;
    return { ...this.#readOnly(query), notCopied };
  }

  /** Copies the new entries of every agent that may have some; answers the agents that could not be read. */
  async #copy(owner: string): Promise<Array<string>> {
    const agents = await exports.Control.getByName(
      controlNameForOwner(owner, this.env.OWNER),
    ).listAgents(owner, true);
    this.#store.setAgents(agents);
    const queue = this.#store.behind(agents);
    const failed: Array<string> = [];
    const worker = async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        const { id } = next;
        const startedAt = Date.now();
        const agent = exports.Agent.getByName(id);
        try {
          let after = next.through;
          for (;;) {
            const page = await agent.sessionRows(after);
            this.#store.add(id, page, startedAt);
            if (page.through <= after) {
              break;
            }
            after = page.through;
          }
        } catch (error) {
          failed.push(id);
          // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
          console.log(
            JSON.stringify({
              event: "sessions_copy_failed",
              agentId: id,
              error: formatError(error),
            }),
          );
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    return failed;
  }

  #readOnly(query: string): QueryResult {
    let result: QueryResult | undefined;
    try {
      this.ctx.storage.transactionSync(() => {
        const cursor = this.ctx.storage.sql.exec(query);
        const rows: QueryResult["rows"] = [];
        let truncated = false;
        for (const row of cursor.raw()) {
          if (rows.length === MAX_ROWS) {
            truncated = true;
            break;
          }
          rows.push(
            row.map((value) =>
              typeof value === "object" && value !== null ? `[${value.byteLength} bytes]` : value,
            ),
          );
        }
        result = { columns: cursor.columnNames, rows, truncated };
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) {
        throw error;
      }
    }
    if (result === undefined) {
      throw new Error("The query gave no result");
    }
    return result;
  }
}
