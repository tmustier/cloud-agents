import { rejects } from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it, vi } from "vite-plus/test";
import { Approval, approvalExtension, approvalReceipts } from "../src/approvals.ts";
import { Control, fake, temporaryState, objects } from "./node-worker.ts";
import type { Directory } from "./node-worker.ts";
import { cuts, record, restore } from "./agent-restart.ts";
import type { Commits } from "./agent-restart.ts";
import { fc } from "./property.ts";

const owner = record.owner;
const identity = { owner, requester: owner };
const written = { ...identity, author: owner, source: "user" as const };
const hold = () =>
  fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit" });

it("a steer wakes every call it put aside despite resets and lost requests or receipts, but no later calls", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          "admission",
          "request",
          "response",
          "signal",
          "signal response",
          "confirmation",
        ),
        fc.boolean(),
        fc.integer({ min: 1, max: 3 }),
        async (loss, reboot, count) => {
          using stored = temporaryState("control");
          const control = new Control(
            stored,
            fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", DOMAIN: "", PORTAL_DOMAIN: "" }),
          );
          objects.Directory.getByName
            .mockClear()
            .mockReturnValue(fake<Directory>({ addSaid: async () => {} }));
          const sends = vi.fn(async () => ({ output: [] }));
          const commits: Commits = [];
          let lost = false;
          const fail = (point: string) => {
            if (!lost && loss === point) {
              lost = true;
              throw new Error("Disconnected");
            }
          };
          const setup: NonNullable<Parameters<typeof restore>[2]> = (bridge, registry, kv) => {
            registry.install(
              defineExtension({
                name: "mail",
                tools: [
                  defineTool({
                    name: "send",
                    description: "Send",
                    parameters: obj({}),
                    execute: sends,
                  }),
                ],
              }),
            );
            registry.install(
              approvalExtension(
                () => true,
                async () => identity,
                (ask) => control.requestApproval(record.id, ask),
                approvalReceipts(kv).remember,
              ),
            );
            Object.assign(bridge, {
              overtakeApprovals: (...args: Parameters<Control["overtakeApprovals"]>) => {
                fail("request");
                const result = control.overtakeApprovals(...args);
                fail("response");
                return result;
              },
              markApprovalDelivered: (...args: Parameters<Control["markApprovalDelivered"]>) => {
                fail("confirmation");
                control.markApprovalDelivered(...args);
              },
            });
          };
          const withSignals = (run: Awaited<ReturnType<typeof restore>>) => {
            vi.mocked(run.agent.harness.signal).mockImplementation(
              async (id, token, key, value) => {
                fail("signal");
                const result = await run.pi.signal(id, token, key, value, context);
                fail("signal response");
                return result;
              },
            );
            return run;
          };
          let run = withSignals(await restore(commits, undefined, setup));
          try {
            run.faux.setResponses([
              fauxAssistantMessage(
                Array.from({ length: count }, () => fauxToolCall("send", {})),
                { stopReason: "toolUse" },
              ),
              hold(),
            ]);
            await run.agent.deliver({ ...written, id: "first", text: "Send" });
            await run.asleep;
            const parked = control.approvals(true);
            expect(parked).toHaveLength(count);
            const first = parked[0];
            if (!first) {
              throw new Error("No parked approval");
            }
            const sent = { ...written, id: "steer", text: "Wait", steer: true };
            const history = loss === "admission" ? cuts(commits, run) : [];
            if (loss === "admission") {
              const submit = run.agent.harness.submit.bind(run.agent.harness);
              run.agent.harness.submit = async (...args) => {
                const result = await submit(...args);
                fail("admission");
                return result;
              };
              await rejects(run.agent.deliver(sent), /Disconnected/);
            } else {
              expect((await run.agent.deliver(sent)).accepted).toBe(true);
            }
            expect(lost).toBe(true);
            if (loss === "admission" || reboot) {
              const cut = history.find(({ after }) => after.startsWith("Pi commit"));
              if (loss === "admission" && !cut) {
                throw new Error("Missing admission commit");
              }
              if (cut) {
                await run.close();
                run = withSignals(await cut.open());
              } else {
                await run.pi.close(context);
                run = withSignals(await restore(commits, run.state, setup));
              }
            }
            const later = [
              { ...first, key: "next" },
              { ...first, taskId: "8888" },
            ];
            for (const call of later) {
              await control.requestApproval(record.id, call);
            }
            await run.agent.sync.onJob();
            await run.agent.sync.onJob();
            expect((await run.agent.deliver(sent)).accepted).toBe(false);
            const remaining = control
              .approvals(true)
              .map(({ key, taskId }) => `${taskId}/${key}`)
              .sort();
            expect(remaining).toEqual(later.map(({ key, taskId }) => `${taskId}/${key}`).sort());
            for (const { taskId, key } of parked) {
              expect(
                control.approvals(false).find((call) => call.key === key && call.taskId === taskId),
              ).toMatchObject({
                decision: { allow: false, wrote: true },
                deliveredAt: expect.any(Number),
              });
            }
            const { tasks } = await run.pi.inspect(context);
            expect(
              tasks.filter(
                ({ record: { state } }) =>
                  state.status === "sleeping" &&
                  state.signals?.some(({ signal }) => signal === Approval.name),
              ),
            ).toEqual([]);
            expect(sends).not.toHaveBeenCalled();
          } finally {
            await run.close();
          }
        },
      ),
      {
        numRuns: 18,
        examples: [
          ["admission", true, 1],
          ["request", true, 2],
          ["response", false, 1],
          ["signal", true, 3],
          ["signal response", false, 2],
          ["confirmation", true, 1],
        ],
      },
    );
  } finally {
    log.mockRestore();
    clock.mockRestore();
  }
});
