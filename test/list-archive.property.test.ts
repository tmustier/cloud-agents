import { expect, it, vi } from "vite-plus/test";
import { isBack, isPutOff } from "../clients/pi-roam/shared/later.ts";
import {
  helpersWithOldBackups,
  writeAsked,
  writeReport,
  writeSeen,
  writeStep,
} from "../src/agent-rows.ts";
import type { AgentFleetReport } from "../src/protocol.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", PORTAL_DOMAIN: "" });
const ask = (at: number) => ({ id: "q", question: "Continue?", options: [], at });
const schedule = (id: string) => ({ id, message: "wake", nextAt: 100, time: { once: 100 } });
const report = {
  status: "idle",
  sandbox: false,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
  updatedAt: 10,
  owed: true,
} as const;

function fleet() {
  const state = nodeState("control");
  const control = new Control(state, env);
  const { sql } = state.storage;
  const start = (id: string, parentId?: string) =>
    control.spawnAgent({
      id,
      owner,
      requester: owner,
      name: id,
      task: "work",
      model: "test",
      status: "idle",
      ...(parentId !== undefined && { parentId }),
    });
  return { control, sql, start, reopen: () => new Control(state, env) };
}

const member = fc.record({
  parent: fc.option(fc.nat(9), { nil: undefined }),
  asked: fc.boolean(),
  through: fc.integer({ min: 1, max: 8 }),
  read: fc.nat(9),
  question: fc.boolean(),
});

const tree = fc.array(member, { minLength: 1, maxLength: 10 }).map((rows) => {
  const paths: Array<Array<string>> = [];
  return rows.map(({ parent, ...row }, i) => {
    const id = String(i);
    const above = i === 0 || parent === undefined ? [] : (paths[parent % i] ?? []);
    const path = [...above, id];
    paths.push(path);
    return { ...row, id, parentId: above.at(-1), path };
  });
});

type Family = typeof tree extends fc.Arbitrary<infer T> ? T : never;
function prepare({ sql }: ReturnType<typeof fleet>, rows: Family) {
  sql.exec("DELETE FROM agents");
  for (const { id, parentId, asked, through, read, question } of rows) {
    sql.exec(
      `INSERT INTO agents(id, parent_id, owner, name, task, model, created_at, status, asked_at, said_through, seen_through, owed, asks)
              VALUES (?, ?, ?, ?, 'work', 'test', 1, 'idle', ?, ?, ?, 1, ?)`,
      id,
      parentId ?? null,
      owner,
      id,
      asked ? 2 : null,
      through,
      read,
      question ? JSON.stringify([ask(4)]) : null,
    );
  }
}

it("a family read never rewinds a faster reader, answers a question or reads a directly addressed child", async () => {
  const server = fleet();
  const { control } = server;
  await fc.assert(
    fc.property(tree, fc.nat(9), fc.nat(9), (rows, pick, entry) => {
      prepare(server, rows);
      const root = String(pick % rows.length);
      control.markSeen(owner, root, entry);
      for (const { id, path, asked, through, read, question } of rows) {
        expect(control.agentForRoute(owner, id)?.needsYou).toBe(question ? "question" : undefined);
        const inherited = path.includes(root) && entry > 0 && !asked;
        const seen =
          id === root
            ? entry === 0
              ? 0
              : Math.max(entry, read)
            : inherited
              ? Math.max(read, through)
              : read;
        control.reportAgentState(owner, id, {
          ...report,
          saidThrough: Math.max(through, read),
          ...(question && { asks: [ask(4)] }),
        });
        const after = control.agent(owner, id);
        expect(after?.unread === true).toBe(Math.max(through, read) > seen);
      }
    }),
  );
});

it("archive refuses new waits and busy work atomically; restoring preserves reads and explicit questions", async () => {
  const server = fleet();
  const { control } = server;
  const change = fc.constantFrom("none", "remove", "replace", "run", "approval");
  await fc.assert(
    fc.property(tree, fc.nat(9), fc.nat(9), change, (rows, pick, other, action) => {
      prepare(server, rows);
      const root = String(pick % rows.length);
      const target = String(other % rows.length);
      const family = rows.filter(({ path }) => path.includes(root)).map(({ id }) => id);
      control.setSchedules(owner, target, [schedule("first")]);
      const { ends } = control.archivePlan(owner, root);
      if (action === "replace" || action === "remove") {
        control.setSchedules(owner, target, action === "replace" ? [schedule("next")] : []);
      }
      if (action === "run" || action === "approval") {
        control.reportAgentState(owner, target, {
          ...report,
          status: "running",
          pendingApprovals: action === "approval" ? 1 : 0,
        });
      }
      const list = () => rows.flatMap(({ id }) => control.agent(owner, id) ?? []);
      const before = list();
      const result = control.archiveAgentTree(owner, root, ends);
      if (
        family.includes(target) &&
        (action === "replace" || action === "run" || action === "approval")
      ) {
        expect(result.archived).toEqual([]);
        expect(action === "replace" ? result.changed : result.busy.includes(target)).toBe(true);
        expect(list()).toEqual(before);
        return;
      }
      expect(result.archived.toSorted()).toEqual(family.toSorted());
      for (const agent of before) {
        const after = control.agent(owner, agent.id);
        if (!family.includes(agent.id)) {
          expect(after).toEqual(agent);
          continue;
        }
        expect(after?.archivedAt).toBeDefined();
        expect(after?.unread).toBeUndefined();
        expect(after?.needsYou).toBeUndefined();
      }
      control.restoreAgents(owner, control.agentTree(owner, root));
      for (const { id, through, read, question } of rows) {
        if (!family.includes(id)) {
          continue;
        }
        const after = control.agent(owner, id);
        expect(after?.archivedAt).toBeUndefined();
        expect(after?.needsYou).toBe(question ? "question" : undefined);
        control.reportAgentState(owner, id, { ...report, saidThrough: Math.max(through, read) });
        expect(control.agent(owner, id)?.unread).toBeUndefined();
      }
    }),
  );
});

it("reading the last visible answer commutes with any number of silent wake-ups", async () => {
  const { control, sql, start } = fleet();
  const gaps = fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 6 });
  await fc.assert(
    fc.property(gaps, fc.nat(6), fc.boolean(), (steps, pick, question) => {
      sql.exec("DELETE FROM agents");
      start("one");
      const first = 7;
      let through = first;
      const readAfter = pick % (steps.length + 1);
      const send = () =>
        control.reportAgentState(owner, "one", {
          ...report,
          saidThrough: through,
          needsAnswer: true,
          ...(question && { asks: [ask(3)] }),
          ...(through > first && { quietSince: first }),
        });
      send();
      for (const [i, gap] of steps.entries()) {
        if (i === readAfter) {
          control.markSeen(owner, "one", first);
        }
        through += gap;
        send();
      }
      if (readAfter === steps.length) {
        control.markSeen(owner, "one", first);
      }
      const current = () => control.agent(owner, "one");
      expect(current()?.unread).toBeUndefined();
      expect(current()?.needsYou).toBe(question ? "question" : undefined);
      control.markSeen(owner, "one", 0);
      expect(current()?.unread).toBe(true);
      control.markSeen(owner, "one", first - 1);
      expect(current()?.unread).toBe(true);
      control.reportAgentState(owner, "one", { ...report, saidThrough: through + 1 });
      control.markSeen(owner, "one", first);
      expect(current()?.unread).toBe(true);
    }),
  );
});

const day = 86_400_000;
const now = 40 * day;
const archiveBoundary = now - 2 * day;
const rest = fc.record({
  child: fc.boolean(),
  reason: fc.oneof(
    fc.constant("quiet"),
    fc.constantFrom(
      "archived",
      "read failure",
      "question",
      "failed with question",
      "working",
      "approval",
      "scheduled",
      "pinned",
      "unread",
      "worked",
      "seen",
      "deadline",
      "until news",
    ),
  ),
  offset: fc.integer({ min: -1, max: 1 }),
});

it("sweeps just quiet active families, leaving open questions and their helpers' backups alone", async () => {
  const { sql, reopen } = fleet();
  await fc.assert(
    fc.asyncProperty(fc.array(rest, { minLength: 1, maxLength: 12 }), async (rows) => {
      sql.exec("DELETE FROM agents");
      const dueBackups: Array<string> = [];
      const families: Array<{ ids: Array<string>; kept: boolean }> = [];
      let family: { ids: Array<string>; kept: boolean } | undefined;
      for (const [i, { child, reason, offset }] of rows.entries()) {
        const id = String(i);
        const parent = child && i > 0 ? String(i - 1) : null;
        const archived = reason === "archived";
        if (parent === null || archived || family === undefined) {
          family = { ids: [], kept: false };
          families.push(family);
        }
        const due = archiveBoundary + offset;
        const updatedAt = reason === "worked" ? due : day;
        const question = reason === "question" || reason === "failed with question";
        const status =
          reason === "working"
            ? "running"
            : reason === "read failure" || reason === "failed with question"
              ? "failed"
              : "idle";
        const later =
          reason === "deadline"
            ? { at: day, until: due }
            : reason === "until news" && family.ids.length === 0
              ? { at: day }
              : undefined;
        sql.exec(
          `INSERT INTO agents(id, parent_id, owner, name, task, model, created_at, status, archived_at, updated_at, seen_at, said_through, seen_through, owed, asks, later, pending_approvals, pinned, schedules)
        VALUES(?, ?, ?, ?, 'task', 'test', 1, ?, ?, ?, ?, 2, ?, 1, ?, ?, ?, ?, ?)`,
          id,
          parent,
          owner,
          id,
          status,
          archived ? day : null,
          updatedAt,
          reason === "seen" ? due : day,
          reason === "unread" ? 1 : 2,
          question ? JSON.stringify([ask(day)]) : null,
          later ? JSON.stringify(later) : null,
          reason === "approval" ? 1 : 0,
          reason === "pinned" ? 1 : 0,
          reason === "scheduled" ? JSON.stringify([schedule(id)]) : null,
        );
        const waiting =
          question || reason === "working" || reason === "approval" || reason === "scheduled";
        if (parent !== null && !waiting && updatedAt < now - 3 * day) {
          dueBackups.push(id);
        }
        if (!archived) {
          family.ids.push(id);
          const recent =
            (reason === "seen" || reason === "worked" || reason === "deadline") && offset >= 0;
          family.kept ||=
            waiting ||
            recent ||
            reason === "pinned" ||
            reason === "unread" ||
            (reason === "until news" && later !== undefined);
        }
      }
      const mayArchive = families.flatMap(({ ids, kept }) => (kept ? [] : ids));
      const control = reopen();
      const agents = new Map(control.listAgents(owner, true).map((agent) => [agent.id, agent]));
      const due = helpersWithOldBackups(sql, owner, agents, now);
      expect(due.toSorted()).toEqual(dueBackups.toSorted());
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      try {
        const archived = await control.archiveQuiet(owner);
        expect(archived.toSorted()).toEqual(mayArchive.toSorted());
        const left = control.listAgents(owner).map(({ id }) => id);
        expect(left.toSorted()).toEqual(
          families.flatMap(({ ids, kept }) => (kept ? ids : [])).toSorted(),
        );
      } finally {
        clock.mockRestore();
      }
    }),
  );
});

const eventInFamily = fc.record({
  id: fc.constantFrom("head", "helper"),
  event: fc.constantFrom(
    "owner",
    "read",
    "question",
    "failed",
    "approval",
    "answer",
    "quiet",
    "step",
    "repeat",
  ),
});

it("Later takes effect from the press, not its arrival; only new family events interrupt it", async () => {
  const { sql, start, control } = fleet();
  const history = fc.array(eventInFamily, { minLength: 1, maxLength: 10 });
  await fc.assert(
    fc.property(
      history,
      fc.nat(10),
      fc.nat(10),
      fc.option(fc.integer({ min: 1, max: 6 }), { nil: undefined }),
      (events, press, delay, duration) => {
        sql.exec("DELETE FROM agents");
        start("head");
        start("helper", "head");
        const at = press % (events.length + 1);
        const until = duration === undefined ? undefined : at + duration;
        const later = until === undefined ? { at } : { at, until };
        const ends = events.length;
        const dispatch = Math.min(at + delay, ends);
        const last = new Map<string, AgentFleetReport>();
        const pending = new Map<string, number>();
        const afterPress = events.slice(at);
        const interrupted = afterPress.some(
          ({ event }) =>
            event === "owner" ||
            event === "question" ||
            event === "approval" ||
            event === "failed" ||
            (event === "answer" && duration === undefined),
        );
        const seen =
          duration !== undefined &&
          afterPress.slice(duration - 1).some(({ id, event }) => id === "head" && event === "read");
        for (let time = 0; time <= ends; time++) {
          const step = events[time - 1];
          if (step !== undefined) {
            const { event, id } = step;
            const previous = last.get(id);
            if (event === "read") {
              writeSeen(sql, owner, id, time, time);
            } else if (event === "owner") {
              writeAsked(sql, owner, id, [], time);
              last.delete(id);
            } else if (event === "step") {
              writeStep(sql, owner, id, "Working", time);
            } else if (event === "repeat") {
              if (previous !== undefined) {
                writeReport(sql, owner, id, previous, time);
              }
            } else {
              const update: AgentFleetReport = { ...report, saidThrough: time, updatedAt: time };
              if (event === "approval") {
                update.status = "waiting_approval";
                update.pendingApprovals = (pending.get(id) ?? 0) + 1;
              } else if (event === "question") {
                update.asks = [ask(time)];
              } else if (event === "failed") {
                update.status = "failed";
              } else if (event === "quiet") {
                update.quietSince = previous?.quietSince ?? previous?.saidThrough ?? 1;
              }
              writeReport(sql, owner, id, update, time);
              last.set(id, update);
              pending.set(id, update.pendingApprovals);
            }
          }
          if (time === dispatch) {
            control.putOffAgent(owner, "head", later);
          }
        }
        const head = control.agent(owner, "head");
        const helper = control.agent(owner, "helper");
        if (!head || !helper) {
          throw new Error("Missing family");
        }
        const back = until !== undefined && until <= ends;
        expect(isPutOff(head, [head, helper], ends)).toBe(!interrupted && !back);
        expect(isBack(head, [head, helper], ends)).toBe(!interrupted && back && !seen);
      },
    ),
  );
});
