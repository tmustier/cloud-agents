import { DurableObject, exports } from "cloudflare:workers";
import type { AppBatch } from "./app-events";
import { controlNameForOwner } from "./auth";
import { formatError } from "./parse";
import { MAX_ROWS } from "./session-query";
import { missingMethod } from "./session-queries";
import { openCells, openPage, packTexts } from "./session-export";
import { compressBefore, SessionStore } from "./sessions";
import type { SqlValue } from "./sessions";
import type { QueryResult } from "./session-query";
import type { SandboxEvent } from "./sandbox-usage";
import { REVISION } from "./revision";

// agent-default (not a user rule): 2026-12-26 — agents whose transcripts are copied at once.
const PARALLEL = 8;
// agent-default (not a user rule): 2026-12-30 — characters compressed after each copy, of an export page, and opened in one answer.
const COMPRESS_CHARS = 4_000_000;
const EXPORT_PAGE_CHARS = 8_000_000;
const OPENED_CHARS = 20_000_000;

const ROLLBACK = new Error("Every query is rolled back");

type Copying = {
  owner: string;
  done: Promise<Array<string>>;
  finish: (notCopied: Array<string>) => void;
  fail: (error: unknown) => void;
};

/**
 * Each owner's queryable copy of their agents' transcripts. Reads run in a transaction that is always rolled back.
 */
export class Sessions extends DurableObject<Env> {
  readonly #store: SessionStore;
  #copying: Copying | undefined;
  #cursor: string | undefined;

  /** The build this object runs, which may lag behind the Worker's for a while after a deploy. */
  revision(): string {
    return REVISION;
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#store = new SessionStore(ctx.storage.sql);
  }

  keepSandboxEvent(agentId: string, at: number, event: SandboxEvent): void {
    this.#store.addSandboxEvent(agentId, at, event);
  }

  e2bCosts(month: string) {
    return this.#store.e2bCosts(month);
  }

  keepAppBatch(batch: AppBatch): void {
    this.#store.addAppBatch(batch, REVISION, Date.now());
  }

  // Busy agents running the pre-queue Worker still call query directly during a rolling deployment.
  async query(owner: string, query: string): Promise<QueryResult & { notCopied: Array<string> }> {
    const notCopied = await this.copy(owner);
    return { ...(await this.read(query)), notCopied };
  }

  exportSchema() {
    return this.#store.exportSchema();
  }

  /** A page of `table` after `after`, with compressed text opened. */
  exportPage(table: string, after: Array<SqlValue> | undefined) {
    return openPage(this.#store.exportPage(table, after, EXPORT_PAGE_CHARS));
  }

  // Cloudflare ends a chain of calls between Workers and Durable Objects at 16, and work an object goes on with after
  // answering continues the chain of whichever call reached it last. A copy made for the asking agent would put every
  // busy agent two calls further along that agent's chain, and their queries further again. An alarm starts a new one.
  async copy(owner: string): Promise<Array<string>> {
    if (this.#copying === undefined) {
      const {
        promise: done,
        resolve: finish,
        reject: fail,
      } = Promise.withResolvers<Array<string>>();
      const copying = { owner, done, finish, fail };
      this.#copying = copying;
      try {
        await this.ctx.storage.setAlarm(Date.now());
      } catch (error) {
        this.#copying = undefined;
        throw error;
      }
      return copying.done;
    }
    return this.#copying.done;
  }

  override async alarm(): Promise<void> {
    const copying = this.#copying;
    if (copying === undefined) {
      return;
    }
    try {
      copying.finish(await this.#copy(copying.owner));
    } catch (error) {
      copying.fail(error);
    } finally {
      this.#copying = undefined;
    }
    await this.#compress().catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "sessions_compress_failed", error: formatError(error) }));
    });
  }

  /** Compresses the next long tool results old enough, after the copy so that no query waits for it. */
  async #compress(): Promise<void> {
    const before = compressBefore(Date.now(), this.ctx.storage.sql.databaseSize);
    const { due, through } = this.#store.dueForCompression(before, COMPRESS_CHARS);
    if (through === undefined) {
      return;
    }
    const packed = await packTexts(due);
    this.#store.compress(packed, through);
    if (packed.length > 0) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "sessions_compressed",
          rows: packed.length,
          chars: packed.reduce((sum, { text }) => sum + text.length, 0),
          bytes: packed.reduce((sum, { gz }) => sum + gz.byteLength, 0),
        }),
      );
    }
  }

  /** Copies the new entries of every agent that may have some; answers the agents that could not be read. */
  async #copy(owner: string): Promise<Array<string>> {
    const control = exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER));
    const { agents, cursor, full } = await control
      .sessionsAgents(owner, this.#cursor)
      .catch(async (error: unknown) => {
        if (!missingMethod(error, "sessionsAgents")) {
          throw error;
        }
        return { agents: await control.listAgents(owner, true), cursor: undefined, full: true };
      });
    this.#store.setAgents(agents);
    const queue = this.#store.behind(agents, full);
    this.#cursor = cursor;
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
            const complete = page.complete === true || page.through <= after;
            this.#store.add(id, { ...page, complete }, startedAt);
            if (complete) {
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
    this.#store.optimize();
    return failed;
  }

  async read(query: string): Promise<QueryResult> {
    let found: (Omit<QueryResult, "rows"> & { rows: Array<Array<SqlValue>> }) | undefined;
    try {
      this.ctx.storage.transactionSync(() => {
        const cursor = this.ctx.storage.sql.exec(query);
        const rows: Array<Array<SqlValue>> = [];
        let truncated = false;
        for (const row of cursor.raw()) {
          if (rows.length === MAX_ROWS) {
            truncated = true;
            break;
          }
          rows.push(row);
        }
        found = { columns: cursor.columnNames, rows, truncated, rowsRead: cursor.rowsRead };
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.log(JSON.stringify({ event: "sessions_query", rowsRead: cursor.rowsRead }));
        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) {
        throw error;
      }
    }
    if (found === undefined) {
      throw new Error("The query gave no result");
    }
    return { ...found, rows: await openCells(found.rows, OPENED_CHARS) };
  }
}
