import type { Ask } from "./asks.ts";
import { isAgentBusy } from "./protocol.ts";
import type { AgentFleetReport, AgentRecord, AgentRunState } from "./protocol.ts";
import type { Sql as StoredSql } from "./sql.ts";

type Sql = {
  exec: (query: string, ...bindings: Array<string | number | null>) => { rowsWritten: number };
};

// agent-default (not a user rule): 2026-12-28 — Thomas agreed to 30 days after archiving, or sooner; a week is when Amp
// deletes an idle machine.
export const BACKUPS_KEPT_MS = 7 * 24 * 3_600_000;
// agent-default (not a user rule): 2026-12-28 — agents whose backups are deleted at a time, as each one's object wakes for it.
const DELETED_AT_ONCE = 20;

// user-rule: 2026-12-30 — "Yes, after 3 days", for agents that others started, archived or not.
export const HELPER_BACKUPS_KEPT_MS = 3 * 24 * 3_600_000;

export type BackupRetentionClock = {
  readonly isHelper: boolean;
  readonly archivedAt: number | null;
  readonly updatedAt: number | null;
  readonly deletedAt: number | null;
  readonly thinnedAt: number | null;
  readonly waiting: boolean;
};

export type BackupRetentionPhase =
  | { readonly kind: "active" }
  | { readonly kind: "archive_settling"; readonly thinAt: number; readonly deleteAt: number }
  | { readonly kind: "due_thin"; readonly deleteAt: number }
  | { readonly kind: "thinned"; readonly deleteAt: number }
  | { readonly kind: "due_delete"; readonly reason: "archived" | "helper_quiet" }
  | { readonly kind: "deleted" };

/** Explicit backup retention state of an agent from its archive, activity, thin and delete clocks. */
export function backupRetentionPhase(
  clock: BackupRetentionClock,
  now: number,
): BackupRetentionPhase {
  const { isHelper, archivedAt, updatedAt, deletedAt, thinnedAt, waiting } = clock;
  if (
    isHelper &&
    !waiting &&
    updatedAt !== null &&
    updatedAt < now - HELPER_BACKUPS_KEPT_MS &&
    (deletedAt === null || deletedAt < updatedAt)
  ) {
    return { kind: "due_delete", reason: "helper_quiet" };
  }
  if (archivedAt !== null) {
    if (deletedAt !== null && deletedAt >= archivedAt) {
      return { kind: "deleted" };
    }
    if (archivedAt < now - BACKUPS_KEPT_MS) {
      return { kind: "due_delete", reason: "archived" };
    }
    const deleteAt = archivedAt + BACKUPS_KEPT_MS;
    if (thinnedAt !== null && thinnedAt >= archivedAt) {
      return { kind: "thinned", deleteAt };
    }
    if (archivedAt < now - ARCHIVE_SETTLED_MS) {
      return { kind: "due_thin", deleteAt };
    }
    return { kind: "archive_settling", thinAt: archivedAt + ARCHIVE_SETTLED_MS, deleteAt };
  }
  if (isHelper && updatedAt !== null && deletedAt !== null && deletedAt >= updatedAt) {
    return { kind: "deleted" };
  }
  return { kind: "active" };
}

/** The agents archived for long enough that their files are to go, those longest archived first. */
export function withOldBackups(sql: StoredSql, owner: string, now: number): Array<string> {
  return sql
    .exec<{ id: string }>(
      `SELECT id FROM agents WHERE owner = ? AND archived_at < ?
         AND (backups_deleted_at IS NULL OR backups_deleted_at < archived_at)
       ORDER BY archived_at LIMIT ?`,
      owner,
      now - BACKUPS_KEPT_MS,
      DELETED_AT_ONCE,
    )
    .toArray()
    .map(({ id }) => id);
}

type Waiting = Pick<AgentRecord, "status" | "pendingApprovals" | "needsYou"> & {
  watches?: ReadonlyArray<unknown>;
  schedules?: ReadonlyArray<unknown>;
};

// agent-default (not a user rule): 2026-12-30 — one that is to go on with its work keeps its files. A scheduled script
// can use them without the agent's last activity moving.
export function isAgentWaiting({
  status,
  pendingApprovals,
  needsYou,
  watches = [],
  schedules = [],
}: Waiting): boolean {
  return (
    isAgentBusy(status) ||
    pendingApprovals > 0 ||
    needsYou === "question" ||
    watches.length + schedules.length > 0
  );
}

/** Whether a single helper agent is still eligible to have its old backups deleted. */
export function isHelperWithOldBackups(
  sql: StoredSql,
  owner: string,
  id: string,
  agent: Waiting | undefined,
  now: number,
): boolean {
  if (agent === undefined || isAgentWaiting(agent)) {
    return false;
  }
  return (
    sql
      .exec(
        `SELECT 1 FROM agents WHERE owner = ? AND id = ? AND parent_id IS NOT NULL AND updated_at < ?
           AND (backups_deleted_at IS NULL OR backups_deleted_at < updated_at) LIMIT 1`,
        owner,
        id,
        now - HELPER_BACKUPS_KEPT_MS,
      )
      .toArray().length > 0
  );
}

/** The agents that others started and whose files are to go, archived or not, those longest quiet first. */
export function helpersWithOldBackups(
  sql: StoredSql,
  owner: string,
  agents: ReadonlyMap<string, Waiting>,
  now: number,
): Array<string> {
  return sql
    .exec<{ id: string }>(
      `SELECT id FROM agents WHERE owner = ? AND parent_id IS NOT NULL AND updated_at < ?
         AND (backups_deleted_at IS NULL OR backups_deleted_at < updated_at)
       ORDER BY updated_at`,
      owner,
      now - HELPER_BACKUPS_KEPT_MS,
    )
    .toArray()
    .flatMap(({ id }) => {
      const agent = agents.get(id);
      return agent === undefined || isAgentWaiting(agent) ? [] : [id];
    })
    .slice(0, DELETED_AT_ONCE);
}

// agent-default (not a user rule): 2026-12-30 — time for an archived agent's sandbox to stop and take its last backup.
export const ARCHIVE_SETTLED_MS = 3_600_000;

/** The archived agents that may still keep the backup before their latest, those longest archived first. */
export function withEarlierBackups(sql: StoredSql, owner: string, now: number): Array<string> {
  return sql
    .exec<{ id: string }>(
      `SELECT id FROM agents WHERE owner = ? AND archived_at < ?
         AND (backups_deleted_at IS NULL OR backups_deleted_at < archived_at)
         AND (backups_thinned_at IS NULL OR backups_thinned_at < archived_at)
       ORDER BY archived_at LIMIT ?`,
      owner,
      now - ARCHIVE_SETTLED_MS,
      DELETED_AT_ONCE,
    )
    .toArray()
    .map(({ id }) => id);
}

export const PAGE_STARTS_MARKED = "pageStartsMarked";

/**
 * Marks the agents the page started before the Worker kept where a start came from. Since 22 December 2026 the page
 * has named each of its starts with a request ID. So did only Slack threads and the Cloudflare costs alert, each with a
 * prefix of its own, and `agent_start`, whose agents have a parent.
 */
export function markPageStartsByRequestId(sql: Sql): void {
  sql.exec(
    `UPDATE agents SET started_in = 'page'
     WHERE started_in IS NULL AND parent_id IS NULL AND request_id IS NOT NULL
       AND request_id NOT LIKE 'slack:%' AND request_id NOT LIKE 'cloudflare-jump:%'`,
  );
}

/** What a running agent does now. */
export function writeStep(
  sql: Sql,
  owner: string,
  id: string,
  step: string | undefined,
  now: number,
): void {
  sql.exec(
    `UPDATE agents SET activity = ?, updated_at = MAX(COALESCE(updated_at, 0), ?)
     WHERE owner = ? AND id = ? AND status IN ('running', 'waiting_approval')`,
    step ?? null,
    now,
    owner,
    id,
  );
}

/** Keeps that its owner just wrote to or answered an agent, so the list shows it working at once. */
export function writeAsked(
  sql: Sql,
  owner: string,
  id: string,
  asks: ReadonlyArray<Ask>,
  now: number,
): void {
  sql.exec(
    `UPDATE agents
     SET activity = CASE WHEN status IN ('running', 'waiting_approval') THEN activity ELSE NULL END,
         retry = CASE WHEN status IN ('running', 'waiting_approval') THEN retry ELSE NULL END,
         status = CASE WHEN COALESCE(pending_approvals, 0) > 0 THEN 'waiting_approval' ELSE 'running' END,
         asked_at = ?,
         updated_at = MAX(COALESCE(updated_at, 0), ?),
         needs_answer = 0,
         replies = NULL,
         asks = ?,
         archived_at = NULL,
         later = NULL
     WHERE owner = ? AND id = ?`,
    now,
    now,
    asks.length === 0 ? null : JSON.stringify(asks),
    owner,
    id,
  );
}

/** What a report sets of an agent's row. A report that changes none of them writes nothing, as Cloudflare bills each row written. */
const REPORTED = [
  "activity",
  "status",
  "sandbox",
  "pending_approvals",
  "usage_input",
  "usage_output",
  "usage_cost",
  "updated_at",
  "seen_through",
  "needs_at",
  "said_at",
  "said_through",
  "quiet_since",
  "owed",
  "needs_answer",
  "replies",
  "asks",
  "topics",
  "plan",
  "retry",
  "archived_at",
] as const;

/** A step of the same run and a later time of activity outlast the report, which knows neither. */
export function writeReport(
  sql: Sql,
  owner: string,
  id: string,
  report: AgentFleetReport & { status: AgentRunState },
  now: number,
): boolean {
  const busy = isAgentBusy(report.status) ? 1 : 0;
  const isNews = report.owed === true && report.quietSince === undefined;
  const needs = report.needsAnswer === true || report.status === "failed";
  const askedAt = Math.max(0, ...(report.asks ?? []).map(({ at }) => at));
  return (
    sql.exec(
      `UPDATE agents SET ${REPORTED.map((column) => `${column} = next.${column}`).join(", ")}
     FROM (SELECT
         CASE WHEN ? AND status IN ('running', 'waiting_approval') THEN activity ELSE ? END AS activity,
         ? AS status, ? AS sandbox, ? AS pending_approvals,
         ? AS usage_input, ? AS usage_output, ? AS usage_cost,
         MAX(COALESCE(updated_at, 0), ?) AS updated_at,
         CASE WHEN seen_through >= ? THEN MAX(seen_through, ?) ELSE seen_through END AS seen_through,
         MAX(COALESCE(needs_at, 0), ?, CASE
           WHEN ? > COALESCE(pending_approvals, 0) THEN ?
           WHEN ? AND (said_through IS NOT ? OR COALESCE(needs_answer, 0) = 0 AND status IS NOT 'failed') THEN ?
           ELSE 0 END) AS needs_at,
         CASE WHEN ? AND (said_through IS NOT ? OR owed IS NOT 1 OR quiet_since IS NOT NULL) THEN ? ELSE said_at END AS said_at,
         ? AS said_through, ? AS quiet_since, ? AS owed, ? AS needs_answer, ? AS replies, ? AS asks, ? AS topics, ? AS plan,
         ? AS retry,
         CASE WHEN ? THEN NULL ELSE archived_at END AS archived_at
       FROM agents WHERE owner = ? AND id = ?) AS next
     WHERE agents.owner = ? AND agents.id = ?
       AND (${REPORTED.map((column) => `agents.${column}`).join(", ")}) IS NOT (${REPORTED.map((column) => `next.${column}`).join(", ")})`,
      busy,
      report.activity ?? null,
      report.status,
      report.sandbox ? 1 : 0,
      report.pendingApprovals,
      report.usageInput,
      report.usageOutput,
      report.usageCost,
      report.updatedAt,
      report.quietSince ?? null,
      report.saidThrough ?? null,
      askedAt,
      report.pendingApprovals,
      now,
      needs && report.quietSince === undefined ? 1 : 0,
      report.saidThrough ?? null,
      now,
      isNews ? 1 : 0,
      report.saidThrough ?? null,
      now,
      report.saidThrough ?? null,
      report.quietSince ?? null,
      report.owed === true ? 1 : 0,
      report.needsAnswer === true ? 1 : 0,
      report.replies === undefined ? null : JSON.stringify(report.replies),
      report.asks === undefined ? null : JSON.stringify(report.asks),
      report.topics === undefined ? null : JSON.stringify(report.topics),
      report.plan === undefined ? null : JSON.stringify(report.plan),
      report.retry === undefined ? null : JSON.stringify(report.retry),
      busy,
      owner,
      id,
      owner,
      id,
    ).rowsWritten > 0
  );
}

/** The owner puts it out of sight at `at` until a time, or until it has something new; undefined takes it back. */
export function writeLater(
  sql: Sql,
  owner: string,
  id: string,
  later: AgentRecord["later"] | undefined,
): void {
  sql.exec(
    "UPDATE agents SET later = ? WHERE owner = ? AND id = ?",
    later === undefined ? null : JSON.stringify(later),
    owner,
    id,
  );
}

/** The owner saw the conversation up to entry `through` at `now`; 0 marks it as unread. */
export function writeSeen(sql: Sql, owner: string, id: string, through: number, now: number): void {
  sql.exec(
    `UPDATE agents SET seen_through = CASE WHEN ? = 0 THEN 0
       ELSE MAX(COALESCE(seen_through, 0), ?, CASE WHEN ? >= quiet_since THEN said_through ELSE 0 END) END,
       seen_at = CASE WHEN ? = 0 THEN seen_at ELSE ? END
     WHERE owner = ? AND id = ?`,
    through,
    through,
    through,
    through,
    now,
    owner,
    id,
  );
}

/** With an agent, its owner has read those below it, whose results came to it, save those they wrote to themselves. */
export function writeSeenBelow(sql: StoredSql, owner: string, id: string) {
  return sql
    .exec<{ id: string }>(
      `WITH RECURSIVE below(id) AS (
       SELECT id FROM agents WHERE owner = ? AND parent_id = ?
       UNION SELECT a.id FROM agents a JOIN below ON a.parent_id = below.id WHERE a.owner = ?)
     UPDATE agents SET seen_through = said_through
     WHERE id IN (SELECT id FROM below) AND COALESCE(asked_at, 0) = 0 AND said_through IS NOT NULL
       AND (seen_through IS NULL OR seen_through < said_through) RETURNING id`,
      owner,
      id,
      owner,
    )
    .toArray();
}

/** Restoring resets the two-day quiet clock without claiming the owner has read a particular message. */
export function writeRestored(sql: Sql, owner: string, id: string, now: number): void {
  sql.exec(
    `UPDATE agents SET archived_at = NULL, later = NULL,
       seen_at = CASE WHEN archived_at IS NOT NULL THEN ? ELSE seen_at END
     WHERE owner = ? AND id = ?`,
    now,
    owner,
    id,
  );
}
