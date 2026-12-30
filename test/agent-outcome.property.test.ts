import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { lastSaid, previousAnswer } from "../src/last-said.ts";
import {
  afterTelling,
  alertReceipt,
  alreadyAlerted,
  judge,
  Judging,
  quietOutcome,
  tellAt,
} from "../src/outcome.ts";
import type { Outcome } from "../src/outcome.ts";
import { fc } from "./property.ts";

it("retires superseded judgements even if they fail or resolve out of order", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.record({ fail: fc.boolean(), finish: fc.nat(8) }), { minLength: 1 }),
      async (steps) => {
        const judging = new Judging();
        const done: Array<number> = [];
        const expected: Array<number> = [];
        const pending: Array<{ at: number; finish: () => Promise<void>; signal: AbortSignal }> = [];
        let active: number | undefined;
        const finish = async (index: number) => {
          const [one] = pending.splice(index, 1);
          if (one === undefined) {
            return;
          }
          if (one.at === active) {
            expected.push(one.at);
            active = undefined;
          }
          await one.finish();
          expect(done).toEqual(expected);
        };
        for (const [at, step] of steps.entries()) {
          const gate = Promise.withResolvers<void>();
          const work = (signal: AbortSignal) => {
            pending.push({
              at,
              signal,
              finish: async () => {
                if (step.fail) {
                  gate.reject(new Error("reader unavailable"));
                } else {
                  gate.resolve();
                }
                await gate.promise.catch(() => {});
              },
            });
            return gate.promise;
          };
          const submit = () => judging.start(at, work, () => done.push(at));
          expect(submit()).toBe(true);
          active = at;
          expect(submit()).toBe(false);
          expect(pending.flatMap(({ signal, at }) => (signal.aborted ? [] : [at]))).toEqual([at]);
          await finish(step.finish);
        }
        while (pending.length > 0) {
          await finish(pending.length - 1);
        }
      },
    ),
  );
});

const quiet = fc.constantFrom("NO_REPLY", "👍", "👩‍🔧");
it("recovers the last meaningful answer and its own request across quiet wakes and tool rounds", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          answer: fc.oneof(quiet, fc.constant("Ready")),
          cut: fc.boolean(),
          tool: fc.boolean(),
        }),
        { minLength: 1 },
      ),
      fc.nat(),
      async (turns, n) => {
        const boundary = n % turns.length;
        let prior: { entry: number; text: string; asked: string } | undefined;
        const entries = turns
          .flatMap(({ answer, cut, tool }, i) => {
            const id = i * 3;
            const asked = `Request ${i}`;
            if (i < boundary && (cut || answer === "Ready")) {
              prior = { entry: id + 2, text: answer, asked };
            }
            return [
              {
                id,
                kind: "cloud.message",
                data: { source: "user" },
                model: [{ role: "user" as const, content: asked, timestamp: i }],
              },
              ...(tool
                ? [
                    {
                      id: id + 1,
                      kind: "pi.assistant",
                      model: [
                        fauxAssistantMessage(
                          [{ type: "text", text: "In progress" }, fauxToolCall("read", {})],
                          { stopReason: "toolUse" },
                        ),
                      ],
                    },
                  ]
                : []),
              {
                id: id + 2,
                kind: "pi.assistant",
                model: [fauxAssistantMessage(answer, { stopReason: cut ? "length" : "stop" })],
              },
            ];
          })
          .reverse();
        const current = lastSaid(entries.filter((e) => e.id <= boundary * 3 + 2)).answer;
        expect(current?.entry).toBe(boundary * 3 + 2);
        const recovered = previousAnswer(entries, boundary * 3 + 2);
        if (prior === undefined) {
          expect(recovered).toBeUndefined();
        } else {
          expect(recovered).toMatchObject(prior);
        }
        if (recovered?.message.stopReason === "length") {
          expect(
            await judge(undefined, {
              asked: recovered.asked ?? "",
              answer: recovered.text,
              truncated: true,
            }),
          ).toMatchObject({ needsAnswer: true, replies: ["Continue"] });
        }
      },
    ),
  );
});

it("a quiet wake commutes with retry or delivery and does not move the read boundary", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.record({ answer: quiet, now: fc.integer() }), { minLength: 1, maxLength: 25 }),
      fc.boolean(),
      (steps, child) => {
        const first = {
          at: 1,
          through: 2,
          owed: true,
          needsAnswer: true,
          line: "Open the gate?",
          replies: ["Yes", "No"],
        };
        const run = { ...first, isChild: child, byOwner: true, failed: false };
        const due = tellAt(run, 1);
        expect(due).toBeGreaterThan(1);
        expect(tellAt({ ...run, owed: false }, 1)).toBeUndefined();
        if (due === undefined) {
          throw new Error("no reminder");
        }
        let outcome: Outcome = { ...first, tellAt: due };
        let delay = 0;
        for (const [i, { answer, now }] of steps.entries()) {
          const wake = (before: Outcome) => ({
            ...quietOutcome({ at: now, through: 3 + i }, before, answer),
            owed: before.owed,
          });
          const retried = afterTelling(wake(outcome), false, now);
          expect(retried).toEqual(wake(afterTelling(outcome, false, now)));
          expect(retried.tellTries).toBe(i + 1);
          const wait = Number(retried.tellAt) - now;
          expect(wait).toBeGreaterThan(0);
          expect(wait).toBeGreaterThanOrEqual(delay);
          expect(wait).toBeLessThanOrEqual(3_600_000);
          delay = wait;
          expect(afterTelling(retried, true, now)).toEqual({
            ...first,
            through: 3 + i,
            quietSince: first.through,
          });
          outcome = retried;
        }
      },
    ),
  );
});

it("only direct alerts that have shown every current question suppress its reminder", async () => {
  const keys = fc.subarray(["Blue", "Gold", "Red"], { minLength: 1 });
  await fc.assert(
    fc.property(
      keys,
      fc.array(fc.record({ lines: keys, hidden: fc.boolean() }), { minLength: 1 }),
      (names, alerts) => {
        const open = names.map((id) => ({ id, question: `Use ${id}?`, options: [], at: 1 }));
        const seen = new Set<string>();
        let receipt: ReturnType<typeof alertReceipt> | undefined;
        for (const { lines, hidden } of alerts) {
          const text =
            (hidden ? "x".repeat(1000) + "\n" : "") +
            lines.map((name) => `**Use ${name}?**`).join("\n");
          if (!hidden) {
            for (const name of lines) {
              seen.add(name);
            }
          }
          receipt = alertReceipt(text, open, receipt);
          expect(alreadyAlerted(receipt, text, open)).toBe(names.every((name) => seen.has(name)));
          expect(
            alreadyAlerted(
              receipt,
              text,
              open.map((q) => ({ ...q, id: `new-${q.id}` })),
            ),
          ).toBe(false);
          expect(alreadyAlerted(receipt, text, [])).toBe(true);
          expect(alreadyAlerted(receipt, text + "!", [])).toBe(false);
        }
      },
    ),
  );
});
