import { handBackOf } from "../clients/pi-roam/shared/hand-back.ts";
import { head, onOneLine } from "./clip.ts";
import { isJsonObject, tryParseJsonObject } from "./parse.ts";
import type { Sql } from "./sql.ts";

/** How a decision reached the owner: as a question, as a call on an approval card, or not at all. */
export type Way = "question" | "approval" | "alone";

/** What became of what the agent recommended, drafted or chose. */
export type Verdict = "stood" | "changed" | "questioned";

// agent-default (not a user rule): 2027-01-02 — the kinds that a week of Thomas's 1,800 decisions fell into, in words
// that don't assume his projects.
export const KINDS = {
  release: ["Releasing or deploying", "whether to ship or deploy something that is built"],
  build: [
    "How to build or fix something",
    "how to build or fix something, how much of it, and whether to",
  ],
  design: [
    "How something looks, reads or behaves",
    "how something should look, read or behave for the people who use it, also when asked whether to build it as shown",
  ],
  settings: [
    "Limits, defaults and infrastructure settings",
    "a value to set: a limit, default, size, how long to keep something, what to pay for a service",
  ],
  rules: [
    "Permissions, security and rules for agents",
    "what agents may do, what needs approval, and how something is secured",
  ],
  money: ["Paying, booking or cancelling", "whether to pay for, book or cancel something now"],
  personal: [
    "Personal plans, places and times",
    "which plan, place, time or thing they prefer for themselves",
  ],
  outside: [
    "Contact with other people, and anything public",
    "what is sent to other people or made public, and whether",
  ],
  next: ["What to work on next", "what to do next or first, and what to leave or stop"],
  housekeeping: [
    "Archiving, cleaning up and naming",
    "archiving, cleaning up, naming, where things go",
  ],
  evidence: ["What a source shows", "what a source or a piece of evidence shows"],
  other: ["Other", "none of these"],
} as const;

export type Kind = keyof typeof KINDS;

export const isKind = (word: string): word is Kind => Object.hasOwn(KINDS, word);

export const isVerdict = (word: string): word is Verdict =>
  word === "stood" || word === "changed" || word === "questioned";

// agent-default (not a user rule): 2027-01-02 — enough of an answer to tell what it says.
const ANSWER_CHARS = 700;
// agent-default (not a user rule): 2027-01-02 — enough of a choice to tell what it was.
const CHOICE_CHARS = 500;
// agent-default (not a user rule): 2027-01-02 — the messages after a choice that may be about it.
const REPLIES = 3;

export type Asked = { question: string; pick?: string; options: Array<string> };

/** The questions of an `ask_owner` call that a person answers in words or by an option. */
export function questionsIn(argumentsJson: string): Array<Asked> {
  const listed = tryParseJsonObject(argumentsJson)?.["questions"];
  if (!Array.isArray(listed)) {
    return [];
  }
  return listed.flatMap((one): Array<Asked> => {
    if (!isJsonObject(one)) {
      return [];
    }
    const { question, pick, options, secret, connect, fill } = one;
    if (
      typeof question !== "string" ||
      secret !== undefined ||
      connect !== undefined ||
      fill !== undefined
    ) {
      return [];
    }
    const labels = (Array.isArray(options) ? options : []).flatMap((option) =>
      isJsonObject(option) && typeof option["label"] === "string" ? [option["label"]] : [],
    );
    return [
      { question, options: labels, ...(typeof pick === "string" && pick !== "" && { pick }) },
    ];
  });
}

const NOT_YET = "\n\nNot answered yet: ";
const SKIPPED = "Skipped without an answer: ";

const asSent = (question: string) => question.replaceAll("\n", "\n│ ");

/** The answers to `open` questions in a message as `settle` of `asks.ts` writes it, and those it says were skipped. */
export function answersIn(open: ReadonlyArray<string>, text: string) {
  const starts = open
    .flatMap((question) => {
      const mark = `${asSent(question)}\n→ `;
      if (text.startsWith(mark)) {
        return [{ question, at: 0, from: mark.length }];
      }
      const at = text.indexOf(`\n\n${mark}`);
      return at === -1 ? [] : [{ question, at, from: at + 2 + mark.length }];
    })
    .toSorted((a, b) => a.at - b.at);
  const answers = new Map<string, string>();
  starts.forEach(({ question, from }, index) => {
    const next = starts[index + 1]?.at ?? text.length;
    let answer = text.slice(from, next);
    for (const end of [NOT_YET, `\n\n${SKIPPED}`, ` ${SKIPPED}`]) {
      const cut = answer.indexOf(end);
      if (cut !== -1) {
        answer = answer.slice(0, cut);
      }
    }
    answers.set(question, answer.replaceAll("\n│ ", "\n").trim());
  });
  const note = text.indexOf(SKIPPED);
  const named = note === -1 ? "" : (text.slice(note + SKIPPED.length).split("\n")[0] ?? "");
  const skipped = open.filter(
    (question) => !answers.has(question) && named.includes(question.replaceAll("\n", " ")),
  );
  return { answers, skipped };
}

const same = (one: string, other: string) =>
  onOneLine(one).toLowerCase() === onOneLine(other).toLowerCase();

const withWords = (answer: string, label: string) =>
  onOneLine(answer)
    .toLowerCase()
    .startsWith(`${onOneLine(label).toLowerCase()}, but `);

type Reply = { reply: "pick" | "other" | "words"; verdict?: Verdict };

/** How a question was answered, and what that says of the option its agent recommended, where no reading is needed. */
export function replyTo({ pick, options }: Pick<Asked, "pick" | "options">, answer: string): Reply {
  const chosen = options.find((label) => same(answer, label) || withWords(answer, label));
  if (chosen === undefined) {
    return { reply: "words" };
  }
  if (pick === undefined) {
    return { reply: "other" };
  }
  return same(chosen, pick)
    ? { reply: "pick", verdict: "stood" }
    : { reply: "other", verdict: "changed" };
}

const isItem = (line: string) => /^\s{0,3}(?:[-*+]|\d+[.)])\s/.test(line);

/** What an answer lists under "Chose for you", one for each item of a list or else the whole of it. */
export function choicesIn(answer: string): Array<string> {
  const chose = handBackOf(answer)
    ?.proof.find(({ kind }) => kind === "chose")
    ?.text.trim();
  if (chose === undefined || chose === "") {
    return [];
  }
  const items: Array<string> = [];
  for (const line of chose.split("\n")) {
    if (isItem(line) || items.length === 0) {
      items.push(line.replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/, ""));
    } else {
      items[items.length - 1] += `\n${line}`;
    }
  }
  return items.flatMap((item) => (item.trim() === "" ? [] : [head(item.trim(), CHOICE_CHARS)]));
}

export type ApprovalRow = {
  agentId: string;
  key: string;
  tool: string;
  /** What the agent said the call is for, or the start of its arguments. */
  text: string;
  at: number;
  outcome: "approved" | "edited" | "refused" | "overtaken" | "expired" | "withdrawn";
  decidedAt: number;
  reason?: string;
};

const APPROVAL_VERDICTS: Record<ApprovalRow["outcome"], Verdict | null> = {
  approved: "stood",
  edited: "changed",
  refused: "changed",
  overtaken: "questioned",
  expired: null,
  withdrawn: null,
};

export type DecisionToRead = {
  id: string;
  way: Way;
  text: string;
  pick: string | null;
  answer: string | null;
  needsVerdict: boolean;
};

export type DecisionLabel = { id: string; kind: Kind; verdict?: Verdict };

type Row = {
  entry: number;
  seq: number;
  at: number | null;
  role: string;
  source: string | null;
  text: string;
  stopReason: string | null;
  toolCallId: string | null;
  toolName: string | null;
  isError: number | null;
};

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, entry INTEGER, way TEXT NOT NULL, at INTEGER NOT NULL,
    text TEXT NOT NULL, pick TEXT, options TEXT, answer TEXT, answered_at INTEGER, reply TEXT, verdict TEXT,
    kind TEXT, read_by TEXT, closed INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS decisions_open ON decisions (agent_id, way) WHERE closed = 0",
  "CREATE INDEX IF NOT EXISTS decisions_unread ON decisions (at) WHERE kind IS NULL",
];

// agent-default (not a user rule): 2027-01-02 — how long messages after a choice are still taken to be about it,
// unless the agent's next answer with choices comes first.
export const REPLY_WINDOW_MS = 6 * 60 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — a choice nobody wrote about for two days is taken to have stood.
export const SILENCE_MS = 2 * 24 * 60 * 60 * 1000;
// agent-default (not a user rule): 2027-01-02 — what the track record counts: the four weeks Sessions keeps whole.
export const RECORD_MS = 28 * 24 * 60 * 60 * 1000;

const BETWEEN_REPLIES = "\n\n‖ ";

const ROWS = `SELECT entry, seq, at, role, source, text, stop_reason AS stopReason, tool_call_id AS toolCallId,
  tool_name AS toolName, is_error AS isError FROM messages`;

/** What the owner decided and what agents decided for them, kept in Sessions beside the transcripts it comes from. */
export class DecisionStore {
  readonly #sql: Sql;

  constructor(sql: Sql) {
    this.#sql = sql;
    for (const statement of SCHEMA) {
      sql.exec(statement);
    }
  }

  /**
   * Takes in what an agent's transcript says after entry `after`, once those rows are in `messages` and `tool_calls`.
   * Answers the last entry it has seen, to go on from.
   */
  add(agentId: string, after: number | null): number | null {
    const rows = this.#sql
      .exec<Row>(
        `${ROWS} WHERE agent_id = ?1 AND entry > ?2 AND (
           (role = 'user' AND source = 'user') OR (role = 'tool_result' AND tool_name = 'ask_owner')
           OR (role = 'assistant' AND stop_reason = 'stop'))
         ORDER BY entry, seq`,
        agentId,
        after ?? Number.MIN_SAFE_INTEGER,
      )
      .toArray();
    const isChild =
      this.#sql
        .exec("SELECT 1 FROM agents WHERE agent_id = ? AND parent_id IS NOT NULL", agentId)
        .toArray().length > 0;
    for (const row of rows) {
      if (row.role === "tool_result") {
        this.#asked(agentId, row);
      } else if (row.role === "user") {
        this.#wrote(agentId, row);
      } else if (!isChild) {
        this.#chose(agentId, row);
      }
    }
    const [last] = this.#sql
      .exec<{ entry: number | null }>(
        "SELECT MAX(entry) AS entry FROM messages WHERE agent_id = ?",
        agentId,
      )
      .toArray();
    return last?.entry ?? null;
  }

  #asked(agentId: string, row: Row): void {
    if (row.isError === 1 || !row.text.startsWith("Asked") || row.toolCallId === null) {
      return;
    }
    const [call] = this.#sql
      .exec<{ arguments: string; entry: number }>(
        "SELECT arguments, entry FROM tool_calls WHERE agent_id = ? AND call_id = ? AND name = 'ask_owner'",
        agentId,
        row.toolCallId,
      )
      .toArray();
    if (call === undefined) {
      return;
    }
    this.#sql.exec(
      `UPDATE decisions SET closed = 1, reply = 'replaced'
       WHERE agent_id = ? AND way = 'question' AND closed = 0 AND entry < ?`,
      agentId,
      call.entry,
    );
    questionsIn(call.arguments).forEach(({ question, pick, options }, n) => {
      this.#sql.exec(
        `INSERT OR IGNORE INTO decisions (id, agent_id, entry, way, at, text, pick, options)
         VALUES (?, ?, ?, 'question', ?, ?, ?, ?)`,
        `${agentId}:${call.entry}:q${n}`,
        agentId,
        call.entry,
        row.at ?? 0,
        question,
        pick ?? null,
        JSON.stringify(options),
      );
    });
  }

  #wrote(agentId: string, row: Row): void {
    const at = row.at ?? 0;
    const open = this.#sql
      .exec<{ id: string; text: string; pick: string | null; options: string | null }>(
        `SELECT id, text, pick, options FROM decisions
         WHERE agent_id = ? AND way = 'question' AND closed = 0 AND entry < ?`,
        agentId,
        row.entry,
      )
      .toArray();
    const { answers, skipped } = answersIn(
      open.map(({ text }) => text),
      row.text,
    );
    for (const { id, text, pick, options } of open) {
      const answer = answers.get(text);
      if (answer !== undefined) {
        const labels: unknown = JSON.parse(options ?? "[]");
        const { reply, verdict } = replyTo(
          {
            options: Array.isArray(labels)
              ? labels.filter((label) => typeof label === "string")
              : [],
            ...(pick !== null && { pick }),
          },
          answer,
        );
        this.#settle(id, reply, verdict, head(answer, ANSWER_CHARS), at);
      } else if (skipped.includes(text)) {
        this.#settle(id, "skipped", undefined, null, at);
      } else if (answers.size === 0) {
        this.#settle(id, "wrote", undefined, head(row.text, ANSWER_CHARS), at);
      }
    }
    if (answers.size > 0) {
      return;
    }
    const said = head(row.text, ANSWER_CHARS);
    for (const { id, answer } of this.#sql
      .exec<{ id: string; answer: string | null }>(
        "SELECT id, answer FROM decisions WHERE agent_id = ? AND way = 'alone' AND closed = 0 AND entry < ?",
        agentId,
        row.entry,
      )
      .toArray()) {
      const replies = [...(answer === null ? [] : answer.split(BETWEEN_REPLIES)), said];
      this.#sql.exec(
        `UPDATE decisions SET reply = 'wrote', answered_at = COALESCE(answered_at, ?), answer = ?, closed = ?
         WHERE id = ?`,
        at,
        replies.join(BETWEEN_REPLIES),
        replies.length >= REPLIES ? 1 : 0,
        id,
      );
    }
  }

  #settle(
    id: string,
    reply: string,
    verdict: Verdict | undefined,
    answer: string | null,
    at: number,
  ): void {
    this.#sql.exec(
      "UPDATE decisions SET closed = 1, reply = ?, verdict = ?, answer = ?, answered_at = ? WHERE id = ?",
      reply,
      verdict ?? null,
      answer,
      at,
      id,
    );
  }

  #chose(agentId: string, row: Row): void {
    const choices = choicesIn(row.text);
    if (choices.length === 0) {
      return;
    }
    const open = this.#sql
      .exec<{ id: string; text: string }>(
        "SELECT id, text FROM decisions WHERE agent_id = ? AND way = 'alone' AND closed = 0 AND entry < ?",
        agentId,
        row.entry,
      )
      .toArray();
    const repeated = new Set(
      open.filter(({ text }) => choices.some((choice) => same(choice, text))).map(({ id }) => id),
    );
    for (const { id } of open) {
      if (!repeated.has(id)) {
        this.#close(id);
      }
    }
    choices.forEach((choice, n) => {
      if (open.some(({ text }) => same(choice, text))) {
        return;
      }
      this.#sql.exec(
        `INSERT OR IGNORE INTO decisions (id, agent_id, entry, way, at, text)
         VALUES (?, ?, ?, 'alone', ?, ?)`,
        `${agentId}:${row.entry}:c${n}`,
        agentId,
        row.entry,
        row.at ?? 0,
        choice,
      );
    });
  }

  #close(id: string): void {
    this.#sql.exec(
      `UPDATE decisions SET closed = 1, reply = COALESCE(reply, 'silence'),
         verdict = CASE WHEN reply IS NULL THEN 'stood' ELSE verdict END WHERE id = ?`,
      id,
    );
  }

  /** Closes the choices whose time for an objection has passed. */
  settle(now: number): void {
    this.#sql.exec(
      `UPDATE decisions SET closed = 1, reply = COALESCE(reply, 'silence'),
         verdict = CASE WHEN reply IS NULL THEN 'stood' ELSE verdict END
       WHERE way = 'alone' AND closed = 0
         AND ((reply IS NULL AND at < ?1) OR (reply IS NOT NULL AND answered_at < ?2))`,
      now - SILENCE_MS,
      now - REPLY_WINDOW_MS,
    );
  }

  /** The time of the newest approval taken in, to ask Control for those since. */
  approvalsThrough(): number {
    const [last] = this.#sql
      .exec<{ at: number | null }>("SELECT MAX(at) AS at FROM decisions WHERE way = 'approval'")
      .toArray();
    return last?.at ?? 0;
  }

  addApprovals(rows: ReadonlyArray<ApprovalRow>): void {
    for (const { agentId, key, tool, text, at, outcome, decidedAt, reason } of rows) {
      this.#sql.exec(
        `INSERT INTO decisions (id, agent_id, way, at, text, answer, answered_at, reply, verdict, closed)
         VALUES (?1, ?2, 'approval', ?3, ?4, ?5, ?6, ?7, ?8, 1)
         ON CONFLICT (id) DO UPDATE SET answer = excluded.answer, answered_at = excluded.answered_at,
           reply = excluded.reply, verdict = excluded.verdict
         WHERE reply IS NOT excluded.reply`,
        `${agentId}:${key.slice(0, 16)}:${at}`,
        agentId,
        at,
        `${tool}: ${text}`,
        reason === undefined ? null : head(reason, ANSWER_CHARS),
        decidedAt,
        outcome === "overtaken" ? "wrote" : outcome,
        APPROVAL_VERDICTS[outcome],
      );
    }
  }

  /** Settled decisions that nobody has read yet, oldest first. */
  unread(limit: number): Array<DecisionToRead> {
    return this.#sql
      .exec<{
        id: string;
        way: Way;
        text: string;
        pick: string | null;
        answer: string | null;
        verdict: string | null;
        reply: string | null;
      }>(
        `SELECT id, way, text, pick, answer, verdict, reply FROM decisions
         WHERE kind IS NULL AND read_by IS NULL AND closed = 1
           AND reply NOT IN ('replaced', 'withdrawn', 'skipped')
         ORDER BY at LIMIT ?`,
        limit,
      )
      .toArray()
      .map(({ id, way, text, pick, answer, verdict, reply }) => ({
        id,
        way,
        text,
        pick,
        answer,
        needsVerdict:
          verdict === null &&
          reply !== "expired" &&
          (way !== "question" || pick !== null) &&
          answer !== null,
      }));
  }

  /** The time of the oldest settled decision nobody has read, if any. */
  oldestUnread(): number | undefined {
    const [oldest] = this.#sql
      .exec<{ at: number | null }>(
        `SELECT MIN(at) AS at FROM decisions
         WHERE kind IS NULL AND read_by IS NULL AND closed = 1
           AND reply NOT IN ('replaced', 'withdrawn', 'skipped')`,
      )
      .toArray();
    return oldest?.at ?? undefined;
  }

  label(labels: ReadonlyArray<DecisionLabel>, reader: string): void {
    for (const { id, kind, verdict } of labels) {
      this.#sql.exec(
        "UPDATE decisions SET kind = ?, verdict = COALESCE(verdict, ?), read_by = ? WHERE id = ?",
        kind,
        verdict ?? null,
        reader,
        id,
      );
    }
  }

  /** Keeps decisions a reader was shown and gave no kind from being shown again. */
  passed(ids: ReadonlyArray<string>, reader: string): void {
    this.#sql.exec(
      "UPDATE decisions SET read_by = ?1 WHERE read_by IS NULL AND id IN (SELECT value FROM json_each(?2))",
      reader,
      JSON.stringify(ids),
    );
  }

  /** How the decisions since `since` went, for each kind that had any. */
  tally(since: number): Array<Tally> {
    return this.#sql
      .exec<Tally>(
        `SELECT kind,
           SUM(way = 'question' AND pick IS NOT NULL AND verdict IS NOT NULL) AS asked,
           SUM(way = 'question' AND pick IS NOT NULL AND verdict = 'stood') AS askedStood,
           SUM(way = 'question' AND pick IS NOT NULL AND verdict = 'changed') AS askedChanged,
           SUM(way = 'question' AND pick IS NOT NULL AND verdict = 'questioned') AS askedQuestioned,
           SUM(way = 'approval' AND verdict IS NOT NULL) AS cards,
           SUM(way = 'approval' AND verdict = 'stood') AS cardsStood,
           SUM(way = 'alone' AND verdict IS NOT NULL) AS alone,
           SUM(way = 'alone' AND verdict IN ('changed', 'questioned')) AS aloneObjected
         FROM decisions WHERE kind IS NOT NULL AND at >= ? GROUP BY kind`,
        since,
      )
      .toArray();
  }
}

export type Tally = {
  kind: string;
  asked: number;
  askedStood: number;
  askedChanged: number;
  askedQuestioned: number;
  cards: number;
  cardsStood: number;
  alone: number;
  aloneObjected: number;
};

const times = (count: number) => (count === 1 ? "once" : `${count} times`);

/** What a new agent is told of how its owner decided before, or nothing while there is too little to tell. */
export function trackRecord(tallies: ReadonlyArray<Tally>): string | undefined {
  const lines = Object.entries(KINDS).flatMap(([kind, [label]]) => {
    const tally = tallies.find((one) => one.kind === kind);
    if (tally === undefined || kind === "other") {
      return [];
    }
    const parts = [
      ...(tally.asked > 0
        ? [
            `asked ${times(tally.asked)} with a recommendation: ${tally.askedStood} taken as it was, ${tally.askedChanged} changed, ${tally.askedQuestioned} came back as a question`,
          ]
        : []),
      ...(tally.cards > 0
        ? [
            `${tally.cards} on an approval card: ${tally.cardsStood} approved as shown, ${tally.cards - tally.cardsStood} changed or sent back`,
          ]
        : []),
      ...(tally.alone > 0
        ? [`decided without asking ${times(tally.alone)}: ${tally.aloneObjected} objected to`]
        : []),
    ];
    return parts.length === 0 ? [] : [`- ${label}: ${parts.join("; ")}.`];
  });
  if (lines.length === 0) {
    return undefined;
  }
  return [
    "How your owner decided in the four weeks before you started, counted from the transcripts of all their agents, by what the decision was about. The table `decisions` of sessions_sql has each one, with their words.",
    ...lines,
  ].join("\n");
}
