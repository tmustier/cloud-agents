import { viewOf } from "./approvals";
import type { AskingCall } from "./approvals";
import {
  buildApprovalResolvedBlocks,
  slackEscape,
  slackUpdateMessage,
  slackVerdict,
} from "./slack";
import type { SlackPostResult, SlackResolution, SlackWriter } from "./slack";
import type { Sql } from "./sql";

export type SlackCall = AskingCall & { key: string };

// agent-default (not a user rule): 2026-12-28 — retry Slack edits a minute apart.
const RETRY_MS = 60_000;
export const SLACK_CARD_RETRY_MS = RETRY_MS;

export type SlackCardRow = {
  readonly shown: number;
  readonly retryAt: number;
  readonly until: number;
  readonly deliveredAt: number | null;
  readonly withdrawnAt: number | null;
  readonly allow: number | null;
  readonly wrote: number | null;
  readonly actor: string | null;
};

/** Explicit lifecycle phase of a tracked Slack approval card. */
export type SlackCardPhase =
  | { readonly kind: "waiting"; readonly wakeAt: number }
  | { readonly kind: "watching_delivery"; readonly wakeAt: number }
  | { readonly kind: "needs_update"; readonly resolution: SlackResolution; readonly dueAt: number }
  | { readonly kind: "ready_to_retire"; readonly dueAt: number };

export type SlackCardUpdateOutcome =
  | { readonly kind: "updated" }
  | { readonly kind: "gone" }
  | { readonly kind: "failed" };

export type SlackCardPostUpdate =
  | { readonly kind: "backoff"; readonly retryAt: number }
  | { readonly kind: "watch_delivery" }
  | { readonly kind: "retire" };

function hasActiveDecision(row: Pick<SlackCardRow, "allow" | "withdrawnAt">): boolean {
  return row.allow !== null && row.withdrawnAt === null;
}

/** Projects a joined `slack_cards` + `approvals` row into its explicit lifecycle phase. */
export function slackCardPhaseOf(row: SlackCardRow, now: number): SlackCardPhase {
  const isDecision = hasActiveDecision(row);
  if (row.allow === null && row.withdrawnAt === null) {
    const dueAt = Math.max(row.until, row.retryAt);
    return now < dueAt
      ? { kind: "waiting", wakeAt: dueAt }
      : { kind: "needs_update", resolution: { ended: "Expired" }, dueAt };
  }
  if (row.shown === 1 && isDecision) {
    if (row.deliveredAt === null && row.until > now) {
      return { kind: "watching_delivery", wakeAt: row.until };
    }
    return {
      kind: "ready_to_retire",
      dueAt: row.deliveredAt !== null ? row.retryAt : row.until,
    };
  }
  const dueAt = row.retryAt;
  if (now < dueAt) {
    return { kind: "waiting", wakeAt: dueAt };
  }
  const resolution: SlackResolution =
    isDecision && !row.wrote
      ? { allow: row.allow === 1, ...(row.actor && { actor: row.actor }) }
      : { ended: row.withdrawnAt === null && !row.wrote ? "Expired" : "Withdrawn" };
  return { kind: "needs_update", resolution, dueAt };
}

/** Pure post-update transition for a Slack card after calling `chat.update`. */
export function afterSlackCardUpdate(
  row: Pick<SlackCardRow, "allow" | "withdrawnAt" | "deliveredAt" | "until">,
  outcome: SlackCardUpdateOutcome,
  now: number,
): SlackCardPostUpdate {
  if (outcome.kind === "failed") {
    return { kind: "backoff", retryAt: now + SLACK_CARD_RETRY_MS };
  }
  if (outcome.kind === "gone") {
    return { kind: "retire" };
  }
  return hasActiveDecision(row) && row.deliveredAt === null && row.until > now
    ? { kind: "watch_delivery" }
    : { kind: "retire" };
}

const DUE = `CASE WHEN a.decision IS NULL AND a.withdrawn_at IS NULL THEN MAX(a.until,c.retry_at)
       WHEN c.shown=1 AND a.delivered_at IS NULL AND a.withdrawn_at IS NULL THEN a.until
       ELSE c.retry_at END`;
const CARDS = `FROM slack_cards c JOIN approvals a USING(agent_id,task_id,key)`;

type Card = SlackCall & {
  channel: string;
  ts: string;
  tool: string;
  argumentsJson: string;
  draft: string | null;
  agentName: string;
  actor: string | null;
  shown: number;
  retry_at: number;
  until: number;
  delivered_at: number | null;
  withdrawn_at: number | null;
  allow: number | null;
  wrote: number | null;
};

export class SlackCardStore {
  readonly #sql: Sql;
  readonly #writers: (call: SlackCall) => Promise<Array<SlackWriter>>;
  constructor(sql: Sql, writers: (call: SlackCall) => Promise<Array<SlackWriter>>) {
    this.#sql = sql;
    this.#writers = writers;
    sql.exec(
      `CREATE TABLE IF NOT EXISTS slack_cards(
        channel TEXT NOT NULL, ts TEXT NOT NULL, agent_id TEXT NOT NULL, task_id TEXT NOT NULL, key TEXT NOT NULL,
        retry_at INTEGER NOT NULL DEFAULT 0, shown INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(channel,ts))`,
    );
  }
  keep({ agentId, taskId, key }: SlackCall, { channel, ts, ok }: SlackPostResult) {
    if (ok && channel && ts) {
      this.#sql.exec(
        "INSERT OR IGNORE INTO slack_cards(channel,ts,agent_id,task_id,key) VALUES(?,?,?,?,?)",
        channel,
        ts,
        agentId,
        taskId,
        key,
      );
    }
  }
  next() {
    return (
      this.#sql.exec<{ at: number | null }>(`SELECT MIN(${DUE}) AS at ${CARDS}`).toArray()[0]?.at ??
      undefined
    );
  }
  async retireOne(token: () => Promise<string | undefined>, now: number) {
    const [row] = this.#sql
      .exec<Card>(
        `SELECT c.channel,c.ts,c.shown,c.retry_at,c.agent_id AS agentId,c.task_id AS taskId,c.key,a.tool,a.arguments AS argumentsJson,a.draft,
      COALESCE(g.name,c.agent_id) AS agentName,a.slack_actor AS actor,a.until,a.delivered_at,a.withdrawn_at,
      json_extract(a.decision,'$.allow') AS allow,json_extract(a.decision,'$.wrote') AS wrote
      ${CARDS} LEFT JOIN agents g ON g.id=c.agent_id WHERE ${DUE}<=? ORDER BY ${DUE} LIMIT 1`,
        now,
      )
      .toArray();
    if (!row) {
      return;
    }
    const { channel, ts, agentName } = row;
    const cardRow: SlackCardRow = {
      shown: row.shown,
      retryAt: row.retry_at,
      until: row.until,
      deliveredAt: row.delivered_at,
      withdrawnAt: row.withdrawn_at,
      allow: row.allow,
      wrote: row.wrote,
      actor: row.actor,
    };
    const phase = slackCardPhaseOf(cardRow, now);
    if (phase.kind === "waiting" || phase.kind === "watching_delivery") {
      return;
    }
    if (phase.kind === "ready_to_retire") {
      this.#sql.exec("DELETE FROM slack_cards WHERE channel=? AND ts=?", channel, ts);
      return;
    }
    const view = viewOf({ ...row, ...(row.draft !== null && { draftJson: row.draft }) });
    let outcome: SlackCardUpdateOutcome;
    try {
      const botToken = await token();
      if (!botToken) {
        outcome = { kind: "failed" };
      } else {
        const result = await slackUpdateMessage(botToken, {
          channel,
          ts,
          text: slackEscape(`${slackVerdict(phase.resolution)}: ${view.title}`),
          blocks: buildApprovalResolvedBlocks({
            agentName,
            view,
            writers: await this.#writers(row),
            ...phase.resolution,
          }),
        });
        outcome = result.ok
          ? { kind: "updated" }
          : result.error === "message_not_found" || result.error === "cant_update_message"
            ? { kind: "gone" }
            : { kind: "failed" };
      }
    } catch {
      outcome = { kind: "failed" };
    }
    const next = afterSlackCardUpdate(cardRow, outcome, now);
    switch (next.kind) {
      case "backoff":
        this.#sql.exec(
          "UPDATE slack_cards SET retry_at=? WHERE channel=? AND ts=?",
          next.retryAt,
          channel,
          ts,
        );
        return;
      case "watch_delivery":
        this.#sql.exec(
          "UPDATE slack_cards SET shown=1,retry_at=0 WHERE channel=? AND ts=?",
          channel,
          ts,
        );
        return;
      case "retire":
        this.#sql.exec("DELETE FROM slack_cards WHERE channel=? AND ts=?", channel, ts);
        return;
    }
  }
}
