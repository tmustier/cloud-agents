import { expect, it } from "vite-plus/test";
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
  return { control, sql, start };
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
