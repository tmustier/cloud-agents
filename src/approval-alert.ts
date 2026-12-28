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
    .exec<Call & { draft: string | null; tries: number }>(
      `SELECT agent_id AS agentId, task_id AS taskId, key, tool, arguments AS argumentsJson, draft, alert_tries AS tries
     FROM approvals WHERE ${DUE} AND alert_at <= ? ORDER BY alert_at LIMIT 1`,
      now,
      now,
    )
    .toArray()[0];
  if (due === undefined) {
    return;
  }
  const { draft, tries, ...call } = due;
  const ids = [call.agentId, call.taskId, call.key];
  sql.exec(
    `UPDATE approvals SET alert_at = ?, alert_tries = ? WHERE ${SAME_CALL}`,
    retryTellAt(tries, now),
    tries + 1,
    ...ids,
  );
  const active = () =>
    sql
      .exec(
        `SELECT 1 FROM approvals WHERE ${SAME_CALL} AND ${OPEN} AND alert_at IS NOT NULL AND alert_tries = ?`,
        ...ids,
        clock(),
        tries + 1,
      )
      .toArray().length > 0;
  let accepted = false;
  const sent = () => {
    if (!accepted) {
      sql.exec(`UPDATE approvals SET alert_at = NULL WHERE ${SAME_CALL}`, ...ids);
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
    if (delivery.kind !== "failed") {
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
