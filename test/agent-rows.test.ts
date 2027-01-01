import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, it } from "vite-plus/test";
import { attentionOf } from "../src/outcome.ts";
import {
  helpersWithOldBackups,
  withEarlierBackups,
  withOldBackups,
  writeAsked,
  writeLater,
  writeReport,
  writeRestored,
  writeSeen,
  writeSeenBelow,
  writeStep,
} from "../src/agent-rows.ts";
import type { AgentRecord } from "../src/protocol.ts";
import { INITIAL_TURN_STATE, reportProjectionOf, transitionTurn } from "../src/turn-outcome.ts";
import type { TurnEvent, TurnState } from "../src/turn-outcome.ts";
import { nodeSql } from "./node-sql.ts";

let database = new DatabaseSync(":memory:");
const sql = {
  exec: (query: string, ...bindings: Array<string | number | null>) => ({
    rowsWritten: Number(database.prepare(query).run(...bindings).changes),
  }),
};
const row = () => ({ ...database.prepare("SELECT * FROM agents").get() });
const changed = () => Number(database.prepare("SELECT changes() AS n").get()?.["n"]);
const REPORT = {
  status: "running",
  sandbox: false,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
  updatedAt: 100,
} as const;
const report = (more: Partial<Parameters<typeof writeReport>[3]> = {}, now = 1000) =>
  writeReport(sql, "ada", "a1", { ...REPORT, ...more }, now);

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec(`CREATE TABLE agents (id TEXT, parent_id TEXT, owner TEXT, status TEXT, activity TEXT, topics TEXT, plan TEXT, sandbox INTEGER,
    pending_approvals INTEGER, usage_input INTEGER, usage_output INTEGER, usage_cost REAL, updated_at INTEGER,
    archived_at INTEGER, said_through INTEGER, quiet_since INTEGER, owed INTEGER, seen_through INTEGER, needs_answer INTEGER, replies TEXT, asks TEXT, retry TEXT, seen_at INTEGER,
    needs_at INTEGER, said_at INTEGER, asked_at INTEGER, later TEXT)`);
  database.exec("INSERT INTO agents (id, owner, status) VALUES ('a1', 'ada', 'idle')");
});

it("keeps a step and its time when a report without a newer entry follows", () => {
  report();
  writeStep(sql, "ada", "a1", "npm test", 500);
  report();
  expect(row()).toMatchObject({ activity: "npm test", updated_at: 500 });
  report({ status: "idle", activity: "Merged", updatedAt: 900, saidThrough: 7, owed: true });
  expect(row()).toMatchObject({ activity: "Merged", updated_at: 900, said_through: 7 });
  writeStep(sql, "ada", "a1", "too late", 950);
  expect(row()).toMatchObject({ activity: "Merged", updated_at: 900 });
});

it("says the first step of a run that began before the list knew the agent was running", () => {
  writeStep(sql, "ada", "a1", "Running the tests", 500);
  expect(row()).toMatchObject({ status: "idle", activity: null });
  report({ activity: "Running the tests" });
  expect(row()).toMatchObject({ status: "running", activity: "Running the tests" });
});

it("says that the model is asked again only while it waits to be", () => {
  const retry = { at: 700, why: "Rate limited" };
  report({ retry });
  expect(row()).toMatchObject({ status: "running", retry: JSON.stringify(retry) });
  report();
  expect(row()).toMatchObject({ status: "running", retry: null });
});

it("marks as seen only what was seen, in whatever order the news arrives", () => {
  writeSeen(sql, "ada", "a1", 900, 10);
  writeSeen(sql, "ada", "a1", 500, 20);
  expect(row()).toMatchObject({ seen_through: 900, seen_at: 20 });
  writeSeen(sql, "ada", "a1", 0, 30);
  expect(row()).toMatchObject({ seen_through: 0, seen_at: 20 });
  writeSeen(sql, "ada", "a1", 900, 40);
  expect(row()).toMatchObject({ seen_through: 900, seen_at: 40 });
  writeSeen(sql, "eve", "a1", 2000, 50);
  expect(row()).toMatchObject({ seen_through: 900, seen_at: 40 });
});

const attention = () => {
  const { said_through: saidThrough, seen_through: seenThrough, needs_answer: asks } = row();
  return attentionOf({
    status: "idle",
    pendingApprovals: 0,
    owed: true,
    archived: false,
    needsAnswer: asks === 1,
    asks: false,
    saidThrough: Number(saidThrough),
    seenThrough: Number(seenThrough),
  });
};

it("stays seen when the run read in the chat is judged afterwards, whatever that finds", () => {
  report();
  writeSeen(sql, "ada", "a1", 7, 1);
  const ended = { status: "idle", updatedAt: 900, saidThrough: 7, owed: true } as const;
  report(ended);
  expect(attention()).toEqual({});
  report({ ...ended, needsAnswer: true, activity: "Asks" });
  expect(attention()).toEqual({});
  report({ ...ended, needsAnswer: true, saidThrough: 11 });
  expect(attention()).toEqual({ unread: true, needsYou: "question" });
});

it.each(["NO_REPLY", "👍"])(
  "is no news at any moment of a wake that ends with %s, whether it was read or not",
  (quiet) => {
    let state: TurnState = INITIAL_TURN_STATE;
    const step = (event: TurnEvent, now: number) => {
      state = transitionTurn(state, event).state;
      const { ended, owed, outcome } = reportProjectionOf(state);
      const isAtWork = state.phase.kind === "running";
      report(
        {
          status: isAtWork ? "running" : "idle",
          ...(ended !== undefined && { saidThrough: ended.through, owed: owed === true }),
          ...(outcome !== undefined && { needsAnswer: outcome.needsAnswer }),
          ...(outcome?.quietSince !== undefined && { quietSince: outcome.quietSince }),
        },
        now,
      );
      const said_at = row()["said_at"];
      return isAtWork ? { said_at } : { ...attention(), said_at };
    };
    const wake = (at: number) =>
      step(
        { kind: "runStarted", text: "", owed: true, byOwner: false, source: "schedule", at },
        at,
      );
    const ends = (at: number, through: number, answer?: string) =>
      step(
        {
          kind: "runEnded",
          end: "answered",
          through,
          isChild: false,
          now: at,
          ...(answer !== undefined && { quiet: answer }),
        },
        at,
      );
    const settles = (runAt: number, endedThrough: number) =>
      step(
        { kind: "quietSettled", runAt, endedThrough, answer: quiet, currentAsks: [] },
        endedThrough * 10,
      );

    wake(10);
    expect(ends(20, 2)).toEqual({ unread: true, said_at: 20 });
    step(
      {
        kind: "verdictApplied",
        runAt: 10,
        endedThrough: 2,
        verdict: { needsAnswer: false, replies: [] },
        targetText: "Done",
        priorAt: 10,
        hadAsksAtEnd: false,
        currentAsks: [],
        isChild: false,
        now: 21,
      },
      21,
    );
    wake(30);
    expect(ends(40, 4, quiet)).toEqual({ unread: true, said_at: 20 });
    expect(settles(30, 4)).toEqual({ unread: true, said_at: 20 });

    writeSeen(sql, "ada", "a1", 4, 45);
    wake(50);
    expect(ends(60, 6, quiet)).toEqual({ said_at: 20 });
    wake(70);
    expect(ends(80, 8, quiet)).toEqual({ said_at: 20 });
    expect(settles(70, 8)).toEqual({ said_at: 20 });
  },
);

it("knows when an agent came to need its owner, and not again while nothing new is asked", () => {
  const ended = { status: "idle", saidThrough: 7, owed: true } as const;
  report(ended, 10);
  expect(row()).toMatchObject({ needs_at: 0, said_at: 10 });
  report({ ...ended, needsAnswer: true }, 20);
  report({ ...ended, needsAnswer: true }, 30);
  expect(row()).toMatchObject({ needs_at: 20, said_at: 10 });
  report({ ...ended, saidThrough: 9, needsAnswer: true, quietSince: 7 }, 40);
  expect(row()).toMatchObject({ needs_at: 20, said_at: 10 });
  report({ ...ended, saidThrough: 11, needsAnswer: true }, 50);
  expect(row()).toMatchObject({ needs_at: 50, said_at: 50 });
  report({ status: "waiting_approval", pendingApprovals: 1 }, 60);
  report({ status: "waiting_approval", pendingApprovals: 1 }, 70);
  expect(row()).toMatchObject({ needs_at: 60 });
  report({ asks: [{ id: "q", question: "Merge?", options: [], at: 65 }] }, 80);
  expect(row()).toMatchObject({ needs_at: 65 });
});

it("keeps until when its owner put it off", () => {
  writeLater(sql, "ada", "a1", { at: 1, until: 5 });
  expect(row()).toMatchObject({ later: '{"at":1,"until":5}' });
  writeLater(sql, "eve", "a1", undefined);
  expect(row()).toMatchObject({ later: '{"at":1,"until":5}' });
  writeLater(sql, "ada", "a1", undefined);
  expect(row()).toMatchObject({ later: null });
});

it("switches an agent to working at once when its owner replies or answers", () => {
  const q1 = { id: "q1", question: "Build voice?", options: [], at: 100 };
  const q2 = { id: "q2", question: "Ship now?", options: [], at: 100 };
  report({
    status: "idle",
    activity: "2 questions: Build voice?",
    needsAnswer: true,
    replies: ["Yes"],
    asks: [q1, q2],
    updatedAt: 500,
  });
  writeLater(sql, "ada", "a1", { at: 600 });
  database.exec("UPDATE agents SET archived_at = 700 WHERE id = 'a1'");

  writeAsked(sql, "ada", "a1", [q2], 1200);
  expect(row()).toMatchObject({
    status: "running",
    activity: null,
    needs_answer: 0,
    replies: null,
    asks: JSON.stringify([q2]),
    asked_at: 1200,
    updated_at: 1200,
    archived_at: null,
    later: null,
  });

  writeStep(sql, "ada", "a1", "Running tests", 1300);
  writeAsked(sql, "ada", "a1", [], 1400);
  expect(row()).toMatchObject({
    status: "running",
    activity: "Running tests",
    asks: null,
    asked_at: 1400,
    updated_at: 1400,
  });
  expect(
    attentionOf({
      status: "running",
      pendingApprovals: 0,
      owed: true,
      archived: false,
      needsAnswer: false,
      asks: false,
    }),
  ).toEqual({});

  report({ status: "waiting_approval", pendingApprovals: 1 });
  writeAsked(sql, "ada", "a1", [], 1500);
  expect(row()).toMatchObject({ status: "waiting_approval", activity: "Running tests" });
});

it("reads the agents below with the one that started them, save one the owner wrote to", () => {
  database.exec(`INSERT INTO agents (id, parent_id, owner, said_through, seen_through, asked_at) VALUES
    ('b1', 'a1', 'ada', 5, 0, NULL), ('b2', 'a1', 'ada', 6, 2, 100), ('c1', 'b1', 'ada', 7, NULL, 0),
    ('d1', NULL, 'ada', 8, 1, NULL), ('e1', 'a1', 'eve', 9, 1, NULL)`);
  expect(
    writeSeenBelow(nodeSql(database), "ada", "a1")
      .map(({ id }) => id)
      .sort(),
  ).toEqual(["b1", "c1"]);
  const seen = database.prepare("SELECT id, seen_through FROM agents WHERE id != 'a1'").all();
  expect(Object.fromEntries(seen.map((one) => [one["id"], one["seen_through"]]))).toEqual({
    b1: 5,
    b2: 2,
    c1: 7,
    d1: 1,
    e1: 1,
  });
});

it("counts Restore as a look, without marking the next answer read or refreshing live rows", () => {
  database.exec(
    "UPDATE agents SET archived_at = 40, seen_at = 10, seen_through = 3, said_through = 4 WHERE id = 'a1'",
  );
  writeRestored(sql, "ada", "a1", 50);
  expect(row()).toMatchObject({ archived_at: null, seen_at: 50, seen_through: 3 });
  writeRestored(sql, "ada", "a1", 60);
  expect(row()).toMatchObject({ seen_at: 50 });
});

it("deletes the backups of agents archived over a week ago, once each time one is archived", () => {
  const stored = nodeSql();
  stored.exec(
    "CREATE TABLE agents (id TEXT, owner TEXT, archived_at INTEGER, backups_deleted_at INTEGER)",
  );
  const day = 86_400_000;
  const now = 100 * day;
  for (const [id, owner, archived, deleted] of [
    ["listed", "ada", null, null],
    ["recent", "ada", now - 6 * day, null],
    ["old", "ada", now - 8 * day, null],
    ["done", "ada", now - 9 * day, now - 2 * day],
    ["again", "ada", now - 10 * day, now - 30 * day],
    ["others", "bob", now - 8 * day, null],
  ] as const) {
    stored.exec("INSERT INTO agents VALUES (?, ?, ?, ?)", id, owner, archived, deleted);
  }
  expect(withOldBackups(stored, "ada", now)).toEqual(["again", "old"]);
});

it("deletes the backups of helpers quiet for three days, archived or not, but of none that waits", () => {
  const stored = nodeSql();
  stored.exec(
    "CREATE TABLE agents (id TEXT, owner TEXT, parent_id TEXT, updated_at INTEGER, backups_deleted_at INTEGER)",
  );
  const day = 86_400_000;
  const now = 100 * day;
  const idle = { status: "idle", pendingApprovals: 0 } as const;
  type State = Pick<AgentRecord, "status" | "pendingApprovals" | "needsYou"> & {
    watches?: Array<string>;
    schedules?: Array<unknown>;
  };
  const agents = new Map<string, State>();
  const add = (
    id: string,
    quietDays: number,
    row: { owner?: string; parent?: null; deleted?: number } = {},
    is: Partial<State> = {},
  ) => {
    const { owner = "ada", parent = "root", deleted = null } = row;
    const worked = now - quietDays * day;
    stored.exec("INSERT INTO agents VALUES (?, ?, ?, ?, ?)", id, owner, parent, worked, deleted);
    agents.set(id, { ...idle, ...is });
  };
  // More than are deleted at a time, and quiet for longer than those that are due.
  for (let index = 0; index < 30; index++) {
    add(`waits${index}`, 20, {}, { schedules: [{}] });
  }
  add("four", 4);
  add("five", 5);
  add("again", 6, { deleted: now - 10 * day });
  add("done", 7, { deleted: now - 2 * day });
  add("recent", 2);
  add("root", 9, { parent: null });
  add("running", 8, {}, { status: "running" });
  add("approval", 8, {}, { pendingApprovals: 1 });
  add("asking", 8, {}, { needsYou: "question" });
  add("scheduled", 8, {}, { schedules: [{}] });
  add("watching", 8, {}, { watches: ["https://github.com/a/b/pull/1"] });
  add("others", 8, { owner: "bob" });
  expect(helpersWithOldBackups(stored, "ada", agents, now)).toEqual(["again", "five", "four"]);
  agents.delete("five");
  expect(helpersWithOldBackups(stored, "ada", agents, now)).toEqual(["again", "four"]);
  for (let index = 0; index < 30; index++) {
    add(`due${index}`, 10 + index);
  }
  expect(helpersWithOldBackups(stored, "ada", agents, now)).toHaveLength(20);
});

it("finds archived agents whose backup before the latest may go, once each time one is archived", () => {
  const stored = nodeSql();
  stored.exec(
    "CREATE TABLE agents (id TEXT, owner TEXT, archived_at INTEGER, backups_deleted_at INTEGER, backups_thinned_at INTEGER)",
  );
  const hour = 3_600_000;
  const now = 1000 * hour;
  for (const [id, owner, archived, deleted, thinned] of [
    ["listed", "ada", null, null, null],
    ["settling", "ada", now - hour / 2, null, null],
    ["old", "ada", now - 3 * hour, null, null],
    ["thinned", "ada", now - 4 * hour, null, now - 2 * hour],
    ["again", "ada", now - 5 * hour, null, now - 9 * hour],
    ["deleted", "ada", now - 6 * hour, now - hour, null],
    ["others", "bob", now - 3 * hour, null, null],
  ] as const) {
    stored.exec("INSERT INTO agents VALUES (?, ?, ?, ?, ?)", id, owner, archived, deleted, thinned);
  }
  expect(withEarlierBackups(stored, "ada", now)).toEqual(["again", "old"]);
});

it("writes nothing for a report that changes nothing, and the next change still", () => {
  report({ status: "idle", activity: "Merged", saidThrough: 7, owed: true, needsAnswer: true });
  expect(changed()).toBe(1);
  const before = row();
  report(
    { status: "idle", activity: "Merged", saidThrough: 7, owed: true, needsAnswer: true },
    2000,
  );
  expect(changed()).toBe(0);
  expect(row()).toEqual(before);
  report(
    { status: "idle", activity: "Merged", saidThrough: 8, owed: true, needsAnswer: true },
    3000,
  );
  expect(changed()).toBe(1);
  expect(row()).toMatchObject({ said_through: 8, said_at: 3000 });
});
