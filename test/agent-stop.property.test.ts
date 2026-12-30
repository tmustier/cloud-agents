import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { InboxDoc, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import { toTimelineEntries } from "../src/timeline-view.ts";
import { isAgentStopped, writeRunControlStorage } from "../src/run-control.ts";
import { restore } from "./agent-restart.ts";
import type { Commits } from "./agent-restart.ts";
import { fc } from "./property.ts";

const message = fc.record({
  steer: fc.boolean(),
  who: fc.constantFrom("aria", "bea", "schedule"),
  text: fc.string({ unit: "grapheme", maxLength: 8 }),
  file: fc.boolean(),
});

it("records each withdrawal exactly once across a reset at every durable stop write, without withdrawing kept wakes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(message, { minLength: 1, maxLength: 5 }),
      fc.boolean(),
      async (messages, guarded) => {
        const commits: Commits = [];
        const { agent, state, storage, close, root, asleep } = await restore(commits);
        let cut = -1;
        try {
          const initial = await root.submit(
            { type: "input", content: "Review", requestId: "review" },
            context,
          );
          await asleep;
          Object.assign(agent.harness, {
            abort: async () => {
              cut = commits.length;
              return root.abort(context);
            },
          });
          const submitted = messages.map(({ who, text, file, steer }, i) => ({
            owner: "aria",
            requester: who,
            author: who,
            id: `m:${i}`,
            steer,
            text,
            source: who === "schedule" ? ("schedule" as const) : ("user" as const),
            keepOnAbort: who === "schedule",
            ...(file &&
              who !== "schedule" && {
                files: [{ id: `f:${i}`, name: "log.txt", contentType: "text/plain", size: 42 }],
              }),
          }));
          expect(await agent.abort("aria", ["prior"])).toEqual([]);
          expect((await initial.status(context)).status).toBe("placed");
          const admission = Promise.all(
            submitted.flatMap((one) => [agent.deliver(one), agent.deliver(one)]),
          );
          const stopping = agent.abort("aria", guarded ? ["review"] : undefined);
          const results = await admission;
          expect(results.map(({ accepted }) => accepted)).toEqual(
            messages.flatMap(() => [true, false]),
          );
          const unread = await stopping;
          expect(unread).toEqual(
            submitted
              .filter(({ author }) => author === "aria")
              .map(({ text, files }) => ({ text, files: files ?? [] })),
          );
          expect((await initial.status(context)).status).toBe("unanswered");
          expect(cut).toBeGreaterThan(0);
          writeRunControlStorage(state.storage.kv, { stopped: true });
          const replay = await Promise.all(submitted.map((one) => agent.deliver(one)));
          expect(replay.some(({ accepted }) => accepted)).toBe(false);
          expect(isAgentStopped(state.storage.kv)).toBe(true);
          expect(await agent.abort("aria", ["review"])).toEqual([]);
          const all = (
            await storage.scanEntries(
              { conversationId: root.id, order: "ascending" },
              100,
              undefined,
              context,
            )
          ).items;
          const expected = toTimelineEntries(all).filter(
            ({ source }) => source === "withdrawn" || source === "stopped",
          );
          expect(
            expected.map(({ messageId, author, files }) => ({ messageId, author, files })),
          ).toEqual([
            { author: "aria" },
            ...submitted
              .filter(({ keepOnAbort }) => !keepOnAbort)
              .map(({ id: messageId, author, files }) => ({ messageId, author, files })),
          ]);
          const prepared = cut;
          for (; cut <= commits.length; cut++) {
            const opened = await restore(commits.slice(0, cut));
            try {
              const entries = (
                await opened.storage.scanEntries(
                  { conversationId: root.id, order: "ascending" },
                  100,
                  undefined,
                  context,
                )
              ).items;
              expect(
                toTimelineEntries(entries).filter(
                  ({ source }) => source === "withdrawn" || source === "stopped",
                ),
                `restart after commit ${cut}/${commits.length}`,
              ).toEqual(cut === prepared ? [] : expected);
              const inbox = await opened.pi.snapshot(InboxDoc, ROOT_CONVERSATION_ID, context);
              if (cut === prepared) {
                expect(inbox?.items).toHaveLength(messages.length);
                continue;
              }
              expect(inbox?.items.map(({ entry }) => entry?.data)).toEqual(
                submitted
                  .filter(({ keepOnAbort }) => keepOnAbort)
                  .map(() => ({
                    source: "schedule",
                    author: "schedule",
                    owner: "aria",
                    requester: "schedule",
                  })),
              );
            } finally {
              await opened.close();
            }
          }
        } finally {
          await close();
        }
      },
    ),
    {
      numRuns: 20,
      examples: [
        [[{ who: "bea", text: "", steer: true, file: true }], false],
        [
          [
            { who: "aria", text: "A", steer: false, file: true },
            { who: "schedule", text: "B", steer: true, file: false },
            { who: "bea", text: "C", steer: true, file: true },
            { who: "aria", text: "D", steer: true, file: false },
          ],
          true,
        ],
      ],
    },
  );
});
