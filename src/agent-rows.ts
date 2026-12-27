import { isAgentBusy } from "./protocol.ts";
import type { AgentFleetReport, AgentRunState } from "./protocol.ts";

type Sql = { exec: (query: string, ...bindings: Array<string | number | null>) => object };

/** What a running agent does now. */
export function writeStep(sql: Sql, owner: string, id: string, step: string, now: number): void {
  sql.exec(
    `UPDATE agents SET activity = ?, updated_at = MAX(COALESCE(updated_at, 0), ?)
     WHERE owner = ? AND id = ? AND status IN ('running', 'waiting_approval')`,
    step,
    now,
    owner,
    id,
  );
}

/** A step of the same run and a later time of activity outlast the report, which knows neither. */
export function writeReport(
  sql: Sql,
  owner: string,
  id: string,
  report: AgentFleetReport & { status: AgentRunState },
): void {
  const busy = isAgentBusy(report.status) ? 1 : 0;
  sql.exec(
    `UPDATE agents
     SET activity = CASE WHEN ? AND status IN ('running', 'waiting_approval') THEN activity ELSE ? END,
         status = ?, sandbox = ?, pending_approvals = ?,
         usage_input = ?, usage_output = ?, usage_cost = ?,
         updated_at = MAX(COALESCE(updated_at, 0), ?),
         seen_through = CASE WHEN seen_through >= ? THEN MAX(seen_through, ?) ELSE seen_through END,
         said_through = ?, owed = ?, needs_answer = ?, replies = ?, asks = ?, topics = ?, retry = ?,
         archived_at = CASE WHEN ? THEN NULL ELSE archived_at END
     WHERE owner = ? AND id = ?`,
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
    report.saidThrough ?? null,
    report.owed === true ? 1 : 0,
    report.needsAnswer === true ? 1 : 0,
    report.replies === undefined ? null : JSON.stringify(report.replies),
    report.asks === undefined ? null : JSON.stringify(report.asks),
    report.topics === undefined ? null : JSON.stringify(report.topics),
    report.retry === undefined ? null : JSON.stringify(report.retry),
    busy,
    owner,
    id,
  );
}

/** The owner saw the conversation up to entry `through` at `now`; 0 marks it as unread. */
export function writeSeen(sql: Sql, owner: string, id: string, through: number, now: number): void {
  sql.exec(
    `UPDATE agents SET seen_through = CASE WHEN ? = 0 THEN 0 ELSE MAX(COALESCE(seen_through, 0), ?) END,
       seen_at = CASE WHEN ? = 0 THEN seen_at ELSE ? END
     WHERE owner = ? AND id = ?`,
    through,
    through,
    through,
    now,
    owner,
    id,
  );
}
