import { DurableObject, exports } from "cloudflare:workers";
import type { AppBatch } from "./app-events";
import { controlNameForOwner } from "./auth";
import { RECORD_MS, trackRecord } from "./decisions";
import { objectName } from "./object-name";
import { formatError } from "./parse";
import { withAgentIdRanges } from "./agent-id-prefix";
import { MAX_ROWS } from "./session-query";
import { missingMethod } from "./session-queries";
import { shownCells, wholeTexts } from "./session-export";
import type { FetchTexts } from "./session-export";
import { archiveKey, gzipLines } from "./session-archive";
import { archiveBefore, SessionStore, trimBefore } from "./sessions";
import type { SqlValue } from "./sessions";
import { restsIn } from "./keep-warm";
import type { Rests } from "./keep-warm";
import type { UseWindow } from "./page-use";
import type { QueryResult } from "./session-query";
import type { SandboxEvent } from "./sandbox-usage";
import { REVISION } from "./revision";

// agent-default (not a user rule): 2026-12-26 — agents whose transcripts are copied at once.
const PARALLEL = 8;
// agent-default (not a user rule): 2026-12-30 — texts trimmed after each copy, characters of an export page, and trimmed texts fetched whole for one answer.
const TRIM_ROWS = 1000;
const EXPORT_PAGE_CHARS = 4_000_000;
const FETCHED_TEXTS = 200;
// agent-default (not a user rule): 2026-12-30 — characters of messages moved to the archive after each copy.
const ARCHIVE_CHARS = 8_000_000;

const ROLLBACK = new Error("Every query is rolled back");

const fetchTextsFor =
  (owns: (agentId: string) => boolean, expectedOwner?: string): FetchTexts =>
  (agentId, refs) => {
    if (!owns(agentId)) {
      return Promise.resolve(refs.map(() => null));
    }
    return exports.Agent.getByName(agentId)
      .sessionTexts(refs, expectedOwner)
      .catch((error: unknown) => {
        if (missingMethod(error, "sessionTexts")) {
          return refs.map(() => null);
        }
        throw error;
      });
  };

const COPY_PASS_KEY = "copyPass";
// agent-default (not a user rule): 2027-01-02 — transcripts copied before decisions were kept are gone through at
// this many agents a copy; Thomas's 2,036 took 8 s in all.
const EARLIER_AGENTS = 200;
// agent-default (not a user rule): 2027-01-02 — a card can wait a day for its answer, and an hour covers clocks.
const APPROVAL_MS = 25 * 60 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — how often Control is asked for approvals that have ended.
const APPROVALS_EVERY_MS = 10 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — a model reads this many decisions in one request, up to three
// requests a copy, and fewer than that many only once the oldest has waited an hour.
const READ_AT_ONCE = 40;
const READS = 3;
const READ_AFTER_MS = 60 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — while decisions older than a day wait to be read, the counts are of
// a part and new agents are shown none.
const UNREAD_MS = 24 * 60 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — after a reading that failed or said nothing, the next one waits.
const READ_AGAIN_MS = 60 * 60 * 1000;

export type CopyPassStorage =
  | { readonly kind: "idle" }
  | { readonly kind: "pending"; readonly owner: string };

type CopyWaiter = PromiseWithResolvers<Array<string>>;

type CopyPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "armed"; readonly owner: string; readonly waiter: CopyWaiter }
  | { readonly kind: "running"; readonly owner: string; waiter?: CopyWaiter };

export class Sessions extends DurableObject<Env> {
  readonly #store: SessionStore;
  #phase: CopyPhase = { kind: "idle" };
  #isDeciding = false;
  #approvalsAt = 0;
  #readAgainAt = 0;
  #cursor: string | undefined;

  // After a deploy, a Durable Object can run the previous build for a while.
  revision(): string {
    return REVISION;
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    objectName(ctx);
    this.#store = new SessionStore(ctx.storage.sql);
  }

  #fetchTexts(owner?: string): FetchTexts {
    const expectedOwner = owner ?? objectName(this.ctx);
    return fetchTextsFor((agentId) => this.#store.ownsAgent(agentId), expectedOwner);
  }

  keepSandboxEvent(agentId: string, at: number, event: SandboxEvent): void {
    this.#store.addSandboxEvent(agentId, at, event);
  }

  async rests(owner: string): Promise<Rests> {
    await this.copy(owner);
    return restsIn(this.ctx.storage.sql, Date.now());
  }

  turnsOf(agentId: string): number {
    return this.ctx.storage.sql
      .exec<{ turns: number }>("SELECT COUNT(*) AS turns FROM turns WHERE agent_id = ?", agentId)
      .one().turns;
  }

  trialMetrics(from: number, to: number, agentIds?: Array<string>) {
    return this.#store.trialMetrics(from, to, agentIds);
  }

  e2bCosts(month: string) {
    return this.#store.e2bCosts(month);
  }

  pageUse(window: UseWindow): string {
    return this.#store.pageUse(window);
  }

  keepAppBatch(batch: AppBatch): void {
    this.#store.addAppBatch(batch, REVISION, Date.now());
  }

  async query(owner: string, query: string): Promise<QueryResult & { notCopied: Array<string> }> {
    const notCopied = await this.copy(owner);
    return { ...(await this.read(query)), notCopied };
  }

  exportSchema() {
    return this.#store.exportSchema();
  }

  async exportPage(table: string, after: Array<SqlValue> | undefined) {
    const page = this.#store.exportPage(table, after, EXPORT_PAGE_CHARS);
    const { rows, notFetched } = await wholeTexts(
      page.rows,
      this.#fetchTexts(),
      Number.POSITIVE_INFINITY,
    );
    return { ...page, rows, notFetched };
  }

  #readPendingCopy(): CopyPassStorage {
    return this.ctx.storage.kv.get<CopyPassStorage>(COPY_PASS_KEY) ?? { kind: "idle" };
  }

  #writePendingCopy(state: CopyPassStorage): void {
    if (state.kind === "idle") {
      this.ctx.storage.kv.delete(COPY_PASS_KEY);
    } else {
      this.ctx.storage.kv.put(COPY_PASS_KEY, state);
    }
  }

  // Cloudflare ends a chain of calls between Workers and Durable Objects at 16, and work an object goes on with after
  // answering continues the chain of whichever call reached it last. A copy made for the asking agent would put every
  // busy agent two calls further along that agent's chain, and their queries further again. An alarm starts a new one.
  async copy(owner: string): Promise<Array<string>> {
    if (this.#phase.kind === "armed") {
      return this.#phase.waiter.promise;
    }
    if (this.#phase.kind === "running") {
      this.#phase.waiter ??= Promise.withResolvers<Array<string>>();
      return this.#phase.waiter.promise;
    }
    const waiter = Promise.withResolvers<Array<string>>();
    const armed: CopyPhase = { kind: "armed", owner, waiter };
    this.#phase = armed;
    this.#writePendingCopy({ kind: "pending", owner });
    try {
      await this.ctx.storage.setAlarm(Date.now());
    } catch (error) {
      if (this.#phase === armed) {
        this.#phase = { kind: "idle" };
        this.#writePendingCopy({ kind: "idle" });
      }
      waiter.reject(error);
    }
    return waiter.promise;
  }

  override async alarm(): Promise<void> {
    if (this.#phase.kind === "running") {
      return;
    }
    let owner: string;
    let waiter: CopyWaiter | undefined;
    if (this.#phase.kind === "armed") {
      ({ owner, waiter } = this.#phase);
    } else {
      const pending = this.#readPendingCopy();
      if (pending.kind !== "pending") {
        return;
      }
      ({ owner } = pending);
    }
    const running: CopyPhase = { kind: "running", owner, ...(waiter !== undefined && { waiter }) };
    this.#phase = running;
    try {
      const notCopied = await this.#copy(owner);
      running.waiter?.resolve(notCopied);
    } catch (error) {
      running.waiter?.reject(error);
    } finally {
      if (this.#phase === running) {
        this.#phase = { kind: "idle" };
        this.#writePendingCopy({ kind: "idle" });
      }
    }
    this.ctx.waitUntil(this.#takeDecisions(owner));
    this.#trim();
    await this.#archive(owner).catch((error: unknown) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "sessions_archive_failed", error: formatError(error) }));
    });
  }

  trackRecord(): string | undefined {
    const now = Date.now();
    const unread = this.#store.decisions.oldestUnread();
    return unread !== undefined && unread < now - UNREAD_MS
      ? undefined
      : trackRecord(this.#store.decisions.tally(now - RECORD_MS));
  }

  async #takeDecisions(owner: string): Promise<void> {
    if (this.#isDeciding) {
      return;
    }
    this.#isDeciding = true;
    try {
      for (const agentId of this.#store.withoutDecisions(EARLIER_AGENTS)) {
        this.#store.takeDecisions(agentId);
      }
      const { decisions } = this.#store;
      const control = exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER));
      const now = Date.now();
      if (now - this.#approvalsAt >= APPROVALS_EVERY_MS) {
        this.#approvalsAt = now;
        decisions.addApprovals(
          await control
            .sessionsApprovals(owner, decisions.approvalsThrough() - APPROVAL_MS)
            .catch((error: unknown) => {
              if (!missingMethod(error, "sessionsApprovals")) {
                throw error;
              }
              return [];
            }),
        );
      }
      decisions.settle(now);
      for (let read = 0; read < READS && now >= this.#readAgainAt; read += 1) {
        const batch = decisions.unread(READ_AT_ONCE);
        const oldest = decisions.oldestUnread();
        if (oldest === undefined || (batch.length < READ_AT_ONCE && now - oldest < READ_AFTER_MS)) {
          break;
        }
        const answer = await control.readDecisions(owner, batch);
        if (answer === undefined || answer.labels.length === 0) {
          this.#readAgainAt = now + READ_AGAIN_MS;
          break;
        }
        decisions.label(answer.labels, answer.model);
        decisions.passed(
          batch.map(({ id }) => id),
          answer.model,
        );
      }
    } catch (error) {
      this.#readAgainAt = Date.now() + READ_AGAIN_MS;
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({ event: "sessions_decisions_failed", error: formatError(error) }),
      );
    } finally {
      this.#isDeciding = false;
    }
  }

  async #archive(owner: string): Promise<void> {
    const batch = this.#store.dueForArchive(
      archiveBefore(Date.now(), this.ctx.storage.sql.databaseSize),
      ARCHIVE_CHARS,
    );
    if (batch === undefined) {
      return;
    }
    const { rows, notFetched } = await wholeTexts(
      batch.messages.rows,
      this.#fetchTexts(owner),
      Number.POSITIVE_INFINITY,
    );
    const put = async (table: string, page: typeof batch.messages) =>
      this.env.FILES.put(
        archiveKey(owner, table, batch.month, batch.first),
        await gzipLines(page),
        { httpMetadata: { contentType: "application/gzip" } },
      );
    await Promise.all([
      ...(batch.toolCalls.rows.length > 0 ? [put("tool_calls", batch.toolCalls)] : []),
      put("messages", { ...batch.messages, rows }),
    ]);
    this.#store.forgetArchived(batch);
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({
        event: "sessions_archived",
        month: batch.month,
        messages: rows.length,
        toolCalls: batch.toolCalls.rows.length,
        notFetched,
      }),
    );
  }

  #trim(): void {
    const { due, through } = this.#store.dueForTrim(trimBefore(Date.now()), TRIM_ROWS);
    if (through !== undefined) {
      this.#store.trim(due, through);
    }
  }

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
        const cursor = this.ctx.storage.sql.exec(withAgentIdRanges(query));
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
    const { rows, notFetched } = await wholeTexts(found.rows, this.#fetchTexts(), FETCHED_TEXTS);
    return { ...found, rows: shownCells(rows), ...(notFetched > 0 && { notFetched }) };
  }
}
