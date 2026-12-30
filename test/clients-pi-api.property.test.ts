import { rejects } from "node:assert/strict";
import { expect, it } from "vite-plus/test";
import { workerApi } from "../clients/pi-roam/cloud/worker-api.ts";
import type { WorkerList } from "../clients/pi-roam/cloud/worker-api.ts";
import { readAskingCall } from "../src/approvals.ts";
import { parseJsonObject } from "../src/parse.ts";
import { fc } from "./property.ts";

const text = fc.string({ unit: "grapheme", maxLength: 8 });
const agent = fc
  .record({
    id: fc.constantFrom("a", "b", "c", "__proto__"),
    task: text,
    updatedAt: fc.nat(10),
    status: fc.constantFrom("idle", "waiting_approval", "running"),
    archivedAt: fc.option(fc.nat(10), { nil: undefined }),
    pinned: fc.boolean(),
    replies: fc.array(text, { maxLength: 2 }),
  })
  .map((row) => ({
    ...row,
    name: row.id,
    createdAt: row.id.charCodeAt(0),
    pendingApprovals: 0,
    usageCost: 0,
    model: "chat",
  }));
const batch = fc.record({
  kind: fc.constantFrom("full", "delta", "delta", "legacy", "failed"),
  agents: fc.uniqueArray(agent, { selector: (row) => row.id, maxLength: 4 }),
  approvals: fc.option(fc.shuffledSubarray(["a", "b", "c"])),
  cursor: fc.tuple(text, text).map(([a, b]) => `${a}/${b}`),
});

it("Pi's incremental polls and restarts give the same lists as a fresh read, using only accepted cursors", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(batch, { minLength: 2, maxLength: 7 }), async (steps) => {
      let before: WorkerList | undefined;
      let cursor: string | undefined;
      const agents = new Map<string, WorkerList["agents"][number]>();
      let waiting: Array<string> = [];
      for (const step of steps) {
        const delta = step.kind === "delta" && cursor !== undefined;
        const rows = step.approvals?.map((agentId) => ({
          agentId,
          key: "same",
          taskId: "1",
          createdAt: agentId.charCodeAt(0),
        }));
        const api = workerApi(
          async (input) => {
            const url = new URL(input);
            if (url.pathname === "/approvals") {
              expect(step.kind).toBe("legacy");
              return Response.json(rows ?? []);
            }
            expect(url.searchParams.get("since")).toBe(cursor ?? null);
            if (step.kind === "failed") {
              return new Response("offline", { status: 503 });
            }
            if (step.kind === "legacy") {
              return Response.json(step.agents);
            }
            return Response.json({
              agents: step.agents,
              cursor: step.cursor,
              delta,
              approvals: rows ?? (delta ? undefined : []),
            });
          },
          "https://worker.example",
          "test-token",
        );
        if (step.kind === "failed") {
          await rejects(api.readList(before), { status: 503 });
          continue;
        }
        const next = await api.readList(before);
        if (!delta) {
          agents.clear();
        }
        for (const row of step.agents) {
          agents.set(row.id, row);
        }
        if (!delta || step.approvals !== null) {
          waiting = step.approvals ?? [];
        }
        if (delta && step.approvals === null) {
          expect(next.approvals).toBe(before?.approvals);
        }
        if (delta && step.agents.length === 0) {
          expect(next.agents).toBe(before?.agents);
        }
        expect(next.agents).toEqual([...agents.values()].sort((a, b) => b.createdAt - a.createdAt));
        expect(next.approvals.map((row) => row.agentId)).toEqual(waiting.toSorted());
        cursor = step.kind === "legacy" ? undefined : step.cursor;
        expect(next.cursor).toBe(cursor);
        before = next;
      }
    }),
  );
});

const ask = fc.record({
  key: fc.uuid(),
  taskId: fc.nat().map(String),
  agentId: fc.uuid(),
  draft: fc.record({ subject: text, body: text, to: text }),
  arguments: fc.record({ draftId: text, to: text }),
});

it("Pi only offers decisions the Worker can match to the exact call, even with identical drafts", async () => {
  await fc.assert(
    fc.asyncProperty(ask, fc.boolean(), text, async (call, allow, reason) => {
      const other = { ...call, agentId: "other", taskId: "other" };
      const approvals = [
        call,
        other,
        { ...call, decision: { allow } },
        { ...call, taskId: undefined },
        { ...call, agentId: "" },
        { ...call, key: "" },
        { ...call, taskId: "" },
        { ...call, agentId: undefined },
      ];
      const posts: Array<Request> = [];
      const api = workerApi(
        async (input, init) => {
          if (init?.method === "POST") {
            posts.push(new Request(input, init));
            return Response.json({ ok: true });
          }
          return Response.json({ agents: [], approvals });
        },
        "https://worker.example",
        "test-token",
      );
      const list = await api.readList();
      expect(list.approvals).toHaveLength(2);
      for (const row of list.approvals) {
        expect(JSON.parse(row.arguments)).toEqual({
          subject: call.draft.subject,
          body: call.draft.body,
          ...call.arguments,
        });
        const { key, agentId, taskId } = row;
        await api.decide({ key, agentId, taskId, allow, reason });
      }
      expect(posts).toHaveLength(2);
      for (const [i, post] of posts.entries()) {
        const expected = i === 0 ? call : other;
        expect(new URL(post.url).pathname).toBe(`/approvals/${expected.key}`);
        const body = parseJsonObject(await post.text());
        expect(body).toMatchObject({ allow, reason });
        expect(readAskingCall(body, true)).toEqual({
          agentId: expected.agentId,
          taskId: expected.taskId,
        });
      }
    }),
  );
});
