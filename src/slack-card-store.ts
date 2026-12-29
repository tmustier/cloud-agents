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
        `SELECT c.channel,c.ts,c.shown,c.agent_id AS agentId,c.task_id AS taskId,c.key,a.tool,a.arguments AS argumentsJson,a.draft,
      COALESCE(g.name,c.agent_id) AS agentName,a.slack_actor AS actor,a.until,a.delivered_at,a.withdrawn_at,
      json_extract(a.decision,'$.allow') AS allow,json_extract(a.decision,'$.wrote') AS wrote
      ${CARDS} LEFT JOIN agents g ON g.id=c.agent_id WHERE ${DUE}<=? ORDER BY ${DUE} LIMIT 1`,
        now,
      )
      .toArray();
    if (!row) {
      return;
    }
    const { channel, ts, actor, agentName, allow } = row;
    const isDecision = allow !== null && row.withdrawn_at === null;
    if (!row.shown || !isDecision) {
      const status: SlackResolution =
        isDecision && !row.wrote
          ? { allow: allow === 1, ...(actor && { actor }) }
          : { ended: row.withdrawn_at === null && !row.wrote ? "Expired" : "Withdrawn" };
      const view = viewOf({ ...row, ...(row.draft !== null && { draftJson: row.draft }) });
      try {
        const botToken = await token();
        if (!botToken) {
          throw new Error("Slack not connected");
        }
        const result = await slackUpdateMessage(botToken, {
          channel,
          ts,
          text: slackEscape(`${slackVerdict(status)}: ${view.title}`),
          blocks: buildApprovalResolvedBlocks({
            agentName,
            view,
            writers: await this.#writers(row),
            ...status,
          }),
        });
        if (
          !result.ok &&
          result.error !== "message_not_found" &&
          result.error !== "cant_update_message"
        ) {
          throw new Error(result.error);
        }
      } catch {
        this.#sql.exec(
          "UPDATE slack_cards SET retry_at=? WHERE channel=? AND ts=?",
          now + RETRY_MS,
          channel,
          ts,
        );
        return;
      }
    }
    if (isDecision && row.delivered_at === null && row.until > now) {
      this.#sql.exec(
        "UPDATE slack_cards SET shown=1,retry_at=0 WHERE channel=? AND ts=?",
        channel,
        ts,
      );
    } else {
      this.#sql.exec("DELETE FROM slack_cards WHERE channel=? AND ts=?", channel, ts);
    }
  }
}
