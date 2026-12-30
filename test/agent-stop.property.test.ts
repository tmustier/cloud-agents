import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  Harness,
  InboxDoc,
  MemoryStorage,
  ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-durable";
import type { HarnessOptions, StorageWrite } from "@earendil-works/pi-durable";
import { expect, it } from "vite-plus/test";
import type { PiHarnessOptions } from "agents/harness/pi";
import { Agent, fake, nodeState, objects } from "./node-worker.ts";
import type { Control } from "./node-worker.ts";
import { toTimelineEntries } from "../src/timeline-view.ts";
import { NO_PROVIDERS } from "../src/own-providers.ts";
import { fc } from "./property.ts";

const restore = async (commits: Array<ReadonlyArray<StorageWrite>>) => {
  const storage = new MemoryStorage();
  for (const batch of commits) {
    storage.prepareCommit(batch).apply();
  }
  const commit = storage.commit.bind(storage);
  storage.commit = async (batches, receive, ctx) => {
    const result = await commit(batches, receive, ctx);
    commits.push(...batches.slice(0, result.stored));
    return result;
  };
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit" }),
  ]);
  const sleep = Promise.withResolvers<void>();
  const options: HarnessOptions = {
    models,
    registry: createRegistry(),
    settings: {
      steeringMode: "all",
      retry: { enabled: true, maxRetries: 2, baseDelayMs: 60_000 },
    },
    now: () => 1000,
    onWake: ({ active, at }) => {
      if (!active && at !== undefined) {
        sleep.resolve();
      }
    },
  };
  let pi: Harness;
  if (commits.length) {
    const state = nodeState("kid");
    state.storage.kv.put("record", { owner: "aria", id: "kid" });
    const instance = new Agent(state, fake<Env>({ OWNER: "aria", PORTAL_DOMAIN: "" }));
    const {
      options: { harness: open },
    } = fake<{ options: PiHarnessOptions }>(instance.harness);
    pi = await open({
      context,
      storage: fake(storage),
      onWake: () => {},
      instrument: () => options,
    });
  } else {
    pi = await Harness.open(storage, options, context);
  }
  const model = faux.getModel();
  const root = await pi.root(context, {
    agent: { model: { provider: model.provider, modelId: model.id } },
  });
  return { storage, pi, root, asleep: sleep.promise };
};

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
        const commits: Array<ReadonlyArray<StorageWrite>> = [];
        const { storage, pi, root, asleep } = await restore(commits);
        let cut = -1;
        try {
          const initial = await root.submit(
            { type: "input", content: "Review", requestId: "review" },
            context,
          );
          await asleep;
          const state = nodeState("kid");
          const agent = new Agent(state, fake<Env>({ OWNER: "aria", PORTAL_DOMAIN: "" }));
          const control = fake<Control>({
            noteAsked: async () => {},
            connectorCatalog: async () => [],
            connectorProblems: async () => [],
            connectorList: async () => [],
            ownProviders: async () => NO_PROVIDERS,
            getFile: async () => undefined,
            restoreAgents: async () => {},
            overtakeApprovals: async () => [],
          });
          objects.Control.getByName.mockReturnValue(control);
          Object.assign(agent.harness, {
            pi: async () => pi,
            submit: async (
              content: string,
              { operationId: requestId, ...options }: { operationId: string },
            ) => {
              const accepted = !(await storage.submissionByRequest(root.id, requestId, context));
              await root.submit({ type: "input", content, requestId, ...options }, context);
              return { accepted, operationId: requestId };
            },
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
          state.storage.kv.put("stopped", true);
          const replay = await Promise.all(submitted.map((one) => agent.deliver(one)));
          expect(replay.some(({ accepted }) => accepted)).toBe(false);
          expect(state.storage.kv.get("stopped")).toBe(true);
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
              await opened.pi.close(context);
            }
          }
        } finally {
          await pi.close(context);
        }
      },
    ),
  );
});
