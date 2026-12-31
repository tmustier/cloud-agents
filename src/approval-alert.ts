import type { ApprovalRecord } from "./approvals.ts";
import { retryTellAt } from "./outcome.ts";
import type { Delivery } from "./owner-message.ts";
import type { Sql } from "./sql.ts";

type Call = Pick<ApprovalRecord, "agentId" | "taskId" | "key" | "tool" | "argumentsJson">;
export type ApprovalNotice = Call & {
  draftJson?: string;
  active: () => boolean;
  sent: () => void;
};

export type ApprovalAlertRow = {
  readonly decision: string | null;
  readonly withdrawnAt: number | null;
  readonly until: number;
  readonly alertAt: number | null;
  readonly alertTries: number;
};

/** Explicit alert delivery state for an approval row. */
export type ApprovalAlertState =
  | { readonly kind: "closed" }
  | { readonly kind: "done" }
  | { readonly kind: "scheduled"; readonly at: number; readonly tries: number }
  | { readonly kind: "due"; readonly at: number; readonly tries: number };

export function approvalAlertStateOf(row: ApprovalAlertRow, now: number): ApprovalAlertState {
  if (row.decision !== null || row.withdrawnAt !== null || row.until <= now) {
    return { kind: "closed" };
  }
  if (row.alertAt === null || row.alertAt >= row.until) {
    return { kind: "done" };
  }
  return row.alertAt <= now
    ? { kind: "due", at: row.alertAt, tries: row.alertTries }
    : { kind: "scheduled", at: row.alertAt, tries: row.alertTries };
}

export type ApprovalAlertEvent =
  | { readonly kind: "claim"; readonly now: number }
  | { readonly kind: "accepted" }
  | { readonly kind: "delivery"; readonly outcome: Delivery["kind"] }
  | { readonly kind: "thrown" };

export type ApprovalAlertSchedule = {
  readonly alertAt: number | null;
  readonly alertTries: number;
};

/** Pure transition for an approval alert's persisted `(alertAt, alertTries)` schedule. */
export function transitionApprovalAlert(
  row: ApprovalAlertRow,
  event: ApprovalAlertEvent,
): ApprovalAlertSchedule {
  switch (event.kind) {
    case "claim": {
      if (approvalAlertStateOf(row, event.now).kind !== "due") {
        return { alertAt: row.alertAt, alertTries: row.alertTries };
      }
      return {
        alertAt: retryTellAt(row.alertTries, event.now),
        alertTries: row.alertTries + 1,
      };
    }
    case "accepted":
      return { alertAt: null, alertTries: row.alertTries };
    case "delivery":
      return event.outcome === "failed"
        ? { alertAt: row.alertAt, alertTries: row.alertTries }
        : { alertAt: null, alertTries: row.alertTries };
    case "thrown":
      return { alertAt: row.alertAt, alertTries: row.alertTries };
  }
}

/** Whether an in-flight alert claim is still the active attempt for an open approval. */
export function isAlertClaimActive(row: ApprovalAlertRow, attempt: number, now: number): boolean {
  return (
    row.decision === null &&
    row.withdrawnAt === null &&
    row.until > now &&
    row.alertAt !== null &&
    row.alertTries === attempt
  );
}

const OPEN = "decision IS NULL AND withdrawn_at IS NULL AND until > ?";
const DUE = `${OPEN} AND alert_at IS NOT NULL AND alert_at < until`;
const SAME_CALL = "agent_id = ? AND task_id = ? AND key = ?";

/** The next initial alert or retry, excluding older approvals for which no receipt was kept. */
export function nextAlert(sql: Sql, now: number): number | undefined {
  return sql
    .exec<{ at: number }>(
      `SELECT alert_at AS at FROM approvals WHERE ${DUE} ORDER BY alert_at LIMIT 1`,
      now,
    )
    .toArray()[0]?.at;
}

/** Claims a due delivery before handing it off. Only a transient failure leaves the retry armed. */
export async function sendDueAlert(
  sql: Sql,
  send: (notice: ApprovalNotice) => Promise<Delivery>,
  clock = Date.now,
): Promise<void> {
  const now = clock();
  const due = sql
    .exec<Call & { draft: string | null; until: number; alertAt: number; tries: number }>(
      `SELECT agent_id AS agentId, task_id AS taskId, key, tool, arguments AS argumentsJson, draft, until, alert_at AS alertAt, alert_tries AS tries
     FROM approvals WHERE ${DUE} AND alert_at <= ? ORDER BY alert_at LIMIT 1`,
      now,
      now,
    )
    .toArray()[0];
  if (due === undefined) {
    return;
  }
  const { draft, until, alertAt, tries, ...call } = due;
  const ids = [call.agentId, call.taskId, call.key];
  const baseRow: ApprovalAlertRow = {
    decision: null,
    withdrawnAt: null,
    until,
    alertAt,
    alertTries: tries,
  };
  const claimed = transitionApprovalAlert(baseRow, { kind: "claim", now });
  sql.exec(
    `UPDATE approvals SET alert_at = ?, alert_tries = ? WHERE ${SAME_CALL}`,
    claimed.alertAt,
    claimed.alertTries,
    ...ids,
  );
  const active = () =>
    sql
      .exec(
        `SELECT 1 FROM approvals WHERE ${SAME_CALL} AND ${OPEN} AND alert_at IS NOT NULL AND alert_tries = ?`,
        ...ids,
        clock(),
        claimed.alertTries,
      )
      .toArray().length > 0;
  let accepted = false;
  const sent = () => {
    if (!accepted) {
      const done = transitionApprovalAlert({ ...baseRow, ...claimed }, { kind: "accepted" });
      sql.exec(`UPDATE approvals SET alert_at = ? WHERE ${SAME_CALL}`, done.alertAt, ...ids);
      accepted = true;
    }
  };
  try {
    const delivery = await send({
      ...call,
      ...(draft !== null && { draftJson: draft }),
      active,
      sent,
    });
    const next = transitionApprovalAlert(
      { ...baseRow, ...claimed },
      { kind: "delivery", outcome: delivery.kind },
    );
    if (next.alertAt === null) {
      sent();
    }
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({
        event: "approval_alert_failed",
        agentId: call.agentId,
        error: error instanceof Error ? error.name : typeof error,
      }),
    );
  }
}
