import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { cuts, restore } from "./agent-restart.ts";
import type { Commits } from "./agent-restart.ts";
import { fc } from "./property.ts";

const queued = fc.record({ keep: fc.boolean(), steer: fc.boolean() });

it("preserves queued messages’ Stop behavior and passes waiting parents on to the retry after a reset at any write", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(queued, { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      async (messages, waited) => {
        const commits: Commits = [];
        const run = await restore(commits);
        const { agent, root, pi, asleep } = run;
        const owner = "aria";
        try {
          await agent.deliver({
            id: "original",
            owner,
            requester: "fern",
            author: "Fern",
            source: "agent",
            text: "Review",
            replyTo: waited
              ? { agentId: "fern", taskId: "2", signalKey: "wait" }
              : { agentId: "fern" },
          });
          await asleep;
          const old = (await pi.snapshot(LiveDoc, root.id, context))?.run;
          if (!old) {
            throw new Error("Expected a live run");
          }
          for (const [i, { keep, steer }] of messages.entries()) {
            await agent.deliver({
              id: `q:${i}`,
              owner,
              requester: owner,
              author: owner,
              source: keep ? "schedule" : "user",
              text: `Item ${i}`,
              keepOnAbort: keep,
              steer,
            });
          }
          const history = cuts(commits, run);
          expect(await agent.retry()).toBe(true);
          expect(history.length).toBeGreaterThan(2);
          for (const { after, open } of history.slice()) {
            const restarted = await open();
            try {
              const { storage, pi, state } = restarted;
              const original = await storage.submissionByRequest(root.id, "original", context);
              const retried = (await pi.getTask(old.taskId, context))?.abortRequested === true;
              const pending = (await pi.inspect(context)).submissions;
              const continuations = pending.filter(({ type }) => type === "continue");
              expect(continuations, after).toHaveLength(retried ? 1 : 0);
              expect(original?.status, after).toBe(retried ? "unanswered" : "placed");
              const [reply] = state.storage.sql.exec(
                "SELECT continued_by FROM pending_replies WHERE operation_id = 'original' AND delivered_at IS NULL",
              );
              expect(reply?.["continued_by"], after).toBe(continuations[0]?.requestId ?? null);
              const inbox = (await pi.snapshot(InboxDoc, root.id, context))?.items ?? [];
              for (const [i, { keep }] of messages.entries()) {
                const item = await storage.submissionByRequest(root.id, `q:${i}`, context);
                expect(["placed", "queued"], after).toContain(item?.status);
                const queued = inbox.find(({ id }) => id === item?.id);
                if (item?.status === "queued") {
                  expect(
                    queued && queued.mode !== "write" ? (queued.onAbort ?? "withdraw") : undefined,
                    after,
                  ).toBe(keep ? "keep" : "withdraw");
                }
              }
            } finally {
              await restarted.close();
            }
          }
        } finally {
          await run.close();
        }
      },
    ),
    {
      numRuns: 12,
      examples: [
        [[{ keep: false, steer: false }], false],
        [
          [
            { keep: true, steer: true },
            { keep: false, steer: false },
          ],
          true,
        ],
      ],
    },
  );
});

it("passes on a new answer after failure only to a parent not already answered, also across a reset", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.string({ unit: "grapheme", maxLength: 14 }),
      async (delivered, key) => {
        const commits: Commits = [];
        const run = await restore(commits);
        const { state, agent, pi, root, faux } = run;
        try {
          const id = `msg:${key}`;
          faux.setResponses([
            fauxAssistantMessage("", { stopReason: "error", errorMessage: "400 bad request" }),
            fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit" }),
          ]);
          await agent.deliver({
            owner: "aria",
            requester: "fern",
            author: "Fern",
            id,
            source: "agent",
            text: "Review",
            replyTo: { agentId: "fern" },
          });
          await root.waitForIdle(context);
          expect((await pi.snapshot(LiveDoc, root.id, context))?.runFailure?.reason).toBe(
            "model_error",
          );
          if (delivered) {
            state.storage.sql.exec("UPDATE pending_replies SET delivered_at = 123");
          }
          const history = cuts(commits, run);
          expect(await agent.retry()).toBe(true);
          for (const { after, open } of history.slice()) {
            const restarted = await open();
            try {
              const next = (await restarted.pi.inspect(context)).submissions.filter(
                ({ type }) => type === "continue",
              );
              const [row] = restarted.state.storage.sql.exec(
                "SELECT continued_by,delivered_at FROM pending_replies",
              );
              expect(row, after).toEqual({
                continued_by: delivered ? null : (next[0]?.requestId ?? null),
                delivered_at: delivered ? 123 : null,
              });
              expect(next.length, after).toBeLessThanOrEqual(1);
            } finally {
              await restarted.close();
            }
          }
        } finally {
          await run.close();
        }
      },
    ),
    { numRuns: 8 },
  );
});
