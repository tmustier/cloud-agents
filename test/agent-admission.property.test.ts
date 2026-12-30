import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect, it } from "vite-plus/test";
import { cuts, record, restore } from "./agent-restart.ts";
import type { Commits } from "./agent-restart.ts";
import { fake, objects } from "./node-worker.ts";
import type { Agent } from "./node-worker.ts";
import { fc } from "./property.ts";
import { QUESTION_CLOSED } from "../src/asks.ts";
import type { Asked } from "../src/outcome.ts";
import type { AgentFleetReport, MessageEnvelope } from "../src/protocol.ts";
import { startAgent } from "../src/start-agent.ts";

const ask = (id: string) => ({ id, question: `Choose ${id}?`, at: 2, options: [] });
const skipped = "Skipped without an answer: Which day?";
const question = { line: "Where?", replies: ["Here"] };
const outcome = { ...question, at: 2, through: 11, owed: true, needsAnswer: true };

it("finishes admitting an answer once, and only once, across every write and a replay", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("free", "answer", "suggestion", "member"),
      fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
      fc.boolean(),
      fc.boolean(),
      fc.string({ unit: "grapheme", maxLength: 8 }),
      async (kind, extra, steer, done, word) => {
        const commits: Commits = [];
        const run = await restore(commits);
        const { agent, state } = run;
        const { kv } = state.storage;
        const plan = { steps: ["Read"], done: Number(done) };
        const byOwner = kind !== "member";
        const writer = byOwner ? record.owner : "bea";
        const open = kind === "suggestion" ? [] : [true, ...extra].map((_, i) => ask(String(i)));
        const answers = open.flatMap(({ id }, i) =>
          i === 0 || extra[i - 1] ? [{ id, text: `Yes ${word}` }] : [],
        );
        const left = byOwner
          ? open.filter(({ id }) => kind === "answer" && !answers.some((one) => one.id === id))
          : open;
        const sent: MessageEnvelope = {
          owner: record.owner,
          requester: writer,
          author: writer,
          source: "user",
          steer,
          id: "one",
          text: kind === "suggestion" ? "Here" : `Message ${word}`,
          ...(kind === "answer" && { answers }),
          ...(kind === "suggestion" && { suggestedFor: outcome.through }),
        };
        const before = {
          asks: open,
          skipped,
          plan,
          outcome,
          question,
          stopped: true,
          archiveOnceDone: true,
        };
        for (const [key, value] of Object.entries(before)) {
          kv.put(key, value);
        }
        const keys = [...Object.keys(before), "lastAnswer"];
        const read = (stored: SyncKvStorage) =>
          Object.fromEntries(keys.map((key) => [key, stored.get(key)]));
        const history = cuts(commits, run);
        try {
          expect((await agent.deliver(sent)).accepted).toBe(true);
          expect(history.length).toBeGreaterThan(1);
          for (const { after, open } of history.slice()) {
            const restarted = await open();
            try {
              const { agent, state, storage, root } = restarted;
              const { kv } = state.storage;
              const admitted = await storage.submissionByRequest(root.id, "one", context);
              const accepted = {
                asks: left,
                ...(byOwner ? { lastAnswer: "one" } : { skipped, question }),
                ...(!done && { plan }),
              };
              expect(read(kv), after).toEqual(admitted ? accepted : before);
              expect(kv.get<Asked>("asked")?.source, after).toBe(admitted ? "user" : undefined);
              expect((await agent.deliver(sent)).accepted, after).toBe(!admitted);
              expect(read(kv), after).toEqual(accepted);
              const asked = kv.get<Asked>("asked");
              expect(asked, after).toMatchObject({ byOwner, owed: true, source: "user" });
              expect(asked?.before, after).toEqual(byOwner ? undefined : outcome);
              expect(asked?.text.includes(skipped), after).toBe(byOwner);
              if (kind === "answer") {
                for (const { id } of answers) {
                  expect(asked?.text, after).toContain(`Choose ${id}?\n→ Yes`);
                }
              }
              kv.put("stopped", true);
              kv.put("asks", [ask("later")]);
              kv.put("skipped", "Later");
              kv.put("lastAnswer", "later");
              kv.put("outcome", { ...outcome, through: 12 });
              const later = read(kv);
              expect((await agent.deliver(sent)).accepted, after).toBe(false);
              if (kind === "answer" || kind === "suggestion") {
                await expect(agent.deliver({ ...sent, id: "late" })).rejects.toThrow(
                  QUESTION_CLOSED,
                );
              }
              expect(read(kv), after).toEqual(later);
              expect(kv.get("asked"), after).toEqual(asked);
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
      numRuns: 14,
      examples: [
        ["answer", [true, false], false, true, "yes"],
        ["member", [false], true, false, ""],
        ["suggestion", [false], false, false, ""],
      ],
    },
  );
});

it("recovers a child's first task and its one return address on either side of the admission commit", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.string({ unit: "grapheme", maxLength: 8 }),
      async (wait, word) => {
        const commits: Commits = [];
        const run = await restore(commits);
        const { agent, state } = run;
        const child = { ...record, task: `Research ${word}`, parentId: "fern", requester: "fern" };
        state.storage.kv.put("record", child);
        const reply = { agentId: "fern", ...(wait && { taskId: "2", signalKey: "parent" }) };
        const history = cuts(commits, run);
        try {
          const { operationId } = await agent.start(child, reply);
          expect(operationId).toBe(`task:${child.id}`);
          expect(history.length).toBeGreaterThan(1);
          for (const { after, open } of history.slice()) {
            const restarted = await open();
            const { state, storage, pi, root } = restarted;
            const routing = () =>
              state.storage.sql
                .exec("SELECT operation_id, parent_id, task_id, signal_key FROM pending_replies")
                .toArray();
            const address = {
              operation_id: operationId,
              parent_id: "fern",
              task_id: wait ? "2" : null,
              signal_key: wait ? "parent" : null,
            };
            try {
              const admitted = await storage.submissionByRequest(root.id, operationId, context);
              expect(routing(), after).toEqual(admitted ? [address] : []);
              objects.Agent.getByName
                .mockClear()
                .mockReturnValueOnce(
                  fake<Agent>({
                    start: async () => {
                      throw new Error(
                        "Internal error in Durable Object storage caused object to be reset",
                      );
                    },
                  }),
                )
                .mockReturnValue(restarted.agent);
              expect(await startAgent(child, reply), after).toEqual({ operationId });
              expect(routing(), after).toEqual([address]);
              expect(state.storage.kv.get("asked"), after).toMatchObject({
                text: child.task,
                owed: false,
                byOwner: false,
                source: "agent",
              });
              expect(
                (await pi.inspect(context)).submissions.map((input) => input.requestId),
                after,
              ).toEqual([operationId]);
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

it("distinguishes a lost request from a lost receipt without needing a restart", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.string({ maxLength: 16 }),
      async (committed, steer, word) => {
        const run = await restore([]);
        const { agent, state, storage, root } = run;
        const { kv } = state.storage;
        kv.put("asks", [ask("where")]);
        kv.put("stopped", true);
        const sent: MessageEnvelope = {
          id: "try",
          owner: record.owner,
          requester: record.owner,
          author: record.owner,
          source: "user",
          text: `Here ${word}`,
          steer,
        };
        const submit = agent.harness.submit.bind(agent.harness);
        agent.harness.submit = async (...args) => {
          agent.harness.submit = submit;
          if (committed) {
            await submit(...args);
          }
          throw new Error("Disconnected");
        };
        try {
          await expect(agent.deliver(sent)).rejects.toThrow("Disconnected");
          expect(kv.get("stopped")).toBe(committed ? undefined : true);
          expect(kv.get("asks")).toEqual(committed ? [] : [ask("where")]);
          expect(kv.get<Asked>("asked")?.text).toBe(committed ? sent.text : undefined);
          expect((await agent.deliver(sent)).accepted).toBe(!committed);
          expect((await storage.submissionByRequest(root.id, "try", context))?.status).toBe(
            "placed",
          );
          expect(kv.get("stopped")).toBeUndefined();
          expect(kv.get<Asked>("asked")?.text).toBe(sent.text);
        } finally {
          await run.close();
        }
      },
    ),
    { numRuns: 12 },
  );
});

const skippedState = (kv: SyncKvStorage) => ({
  asks: kv.get("asks"),
  skipped: kv.get("skipped"),
  outcome: kv.get("outcome"),
  question: kv.get("question"),
});

it("skipping questions updates the remaining cards, reminder and next owner message together across a reset", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.boolean(), { maxLength: 8 }),
      fc.boolean(),
      async (more, prior) => {
        const selected = [true, ...more];
        const open = selected.map((_, i) => ask(String(i)));
        const closed = open.filter((_, i) => selected[i]);
        const left = open.filter((_, i) => !selected[i]);
        const ids = ["obsolete", ...closed.map(({ id }) => id).reverse(), "0"];
        const first = left[0]?.question;
        const line = left.length > 1 ? `${left.length} questions: ${first}` : first;
        const old = { ...outcome, tellAt: 10_000, tellTries: 1 };
        const next =
          left.length > 0
            ? { ...old, line, replies: [], unsure: false }
            : { ...outcome, needsAnswer: false, replies: [] };
        const note = `Skipped without an answer: ${closed.map(({ question }) => question).join(" · ")}`;
        const notes = prior ? `${skipped}\n${note}` : note;
        const expected = {
          asks: left,
          skipped: notes,
          outcome: next,
          question: left.length > 0 ? question : undefined,
        };
        let listed: AgentFleetReport | undefined;
        const commits: Commits = [];
        const run = await restore(commits, undefined, (control) => {
          Object.assign(control, {
            reportAgentState: async (_owner: string, _id: string, report: AgentFleetReport) => {
              listed = report;
              return [];
            },
          });
        });
        try {
          const { kv } = run.state.storage;
          kv.put("asks", open);
          if (prior) {
            kv.put("skipped", skipped);
          }
          kv.put("outcome", old);
          kv.put("question", question);
          const history = cuts(commits, run);
          await run.agent.skipAsks(ids);
          expect(history.length).toBeGreaterThan(0);
          for (const { after, open } of history.slice()) {
            const restarted = await open();
            try {
              const { kv } = restarted.state.storage;
              expect(skippedState(kv), after).toEqual(expected);
              listed = undefined;
              await restarted.agent.skipAsks(ids);
              expect(skippedState(kv), after).toEqual(expected);
              expect(listed, after).toMatchObject({
                needsAnswer: next.needsAnswer,
                replies: [],
                ...(left.length > 0 && { asks: left, activity: line }),
              });
              expect((await restarted.pi.inspect(context)).submissions).toEqual([]);
              const owner = record.owner;
              await restarted.agent.deliver({
                owner,
                requester: owner,
                author: owner,
                source: "user",
                id: "next",
                text: "Hi",
              });
              expect(kv.get<Asked>("asked")?.text).toBe(`Hi\n\n${notes}`);
              expect(kv.get("skipped")).toBeUndefined();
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
      numRuns: 14,
      examples: [
        [[], true],
        [[false, true, false], false],
      ],
    },
  );
});
