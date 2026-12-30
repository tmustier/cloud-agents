import type { Observation } from "everystate";
import { expect, it } from "vite-plus/test";
import type { ChildResultPayload } from "../src/protocol.ts";
import { replyQueue } from "../src/replies.ts";
import type { PendingReplyRow } from "../src/replies.ts";
import { assertConforms } from "./conform.ts";
import { fc } from "./property.ts";

const results = ["done", "aborted", "model_error", "withdrawn"] as const;
const result = fc.constantFrom(...results);
type Result = (typeof results)[number] | "quiet";
const failures = ["request", "acknowledgement", "none"] as const;
const fault = fc.constantFrom(...failures);
type Fault = (typeof failures)[number];

function child() {
  const rows = new Map<string, PendingReplyRow>();
  const settlements = new Map<string, string>();
  const answers = new Map<string, ChildResultPayload>();
  const messages = new Map<string, string>();
  const signals = new Map<string, ChildResultPayload>();
  const threads: Array<{ channel: string; thread: string; ids: Array<string> }> = [];
  const send = replyQueue();
  let currentFlag = true;
  function setCurrent(isCurrent: boolean) {
    currentFlag = isCurrent;
  }
  function add(
    id: string,
    parent: string,
    wait: boolean,
    end: Result,
    run: number,
    thread?: string,
  ) {
    rows.set(id, {
      operation_id: id,
      parent_id: thread === undefined ? parent : null,
      task_id: wait ? `task:${id}` : null,
      signal_key: wait ? id : null,
      slack_channel: thread === undefined ? null : parent,
      slack_thread_ts: thread ?? null,
    });
    const done = end === "done" || end === "quiet";
    if (end !== "withdrawn") {
      settlements.set(id, `${done ? "answer" : "failure"}:${run}`);
    }
    answers.set(id, {
      operationId: id,
      childId: "child",
      childName: "Finn",
      ...(done
        ? { status: "done", text: end === "quiet" ? " \nNO_REPLY\t" : "Finished" }
        : { status: "unanswered", reason: end === "withdrawn" ? "aborted" : end }),
    });
  }
  function flush(faults: Array<Fault>, pending = new Set<string>()) {
    const deliver = (accept: () => void, deduplicated: boolean) => {
      const lost = faults.shift();
      if (lost === "request") {
        throw new Error("RPC failed");
      }
      accept();
      if (deduplicated && lost === "acknowledgement") {
        throw new Error("RPC response lost");
      }
    };
    return send(
      {
        outstanding: () => [...rows.values()],
        wait: async (id) => answers.get(id),
        settlement: async (id) => settlements.get(id),
        current: () => currentFlag,
        message: async (parent, id, text) =>
          deliver(() => {
            const key = `${parent}/${id}`;
            if (!messages.has(key)) {
              messages.set(key, text);
            }
          }, true),
        signal: async (parent, task, key, payload) =>
          deliver(() => {
            signals.set(`${parent}/${task}/${key}`, payload);
          }, true),
        slack: async (channel, thread, _payload, ids) =>
          deliver(() => threads.push({ channel, thread, ids }), false),
        delivered: (ids) => ids.forEach((id) => rows.delete(id)),
      },
      pending,
    );
  }
  return { add, flush, setCurrent, rows, messages, signals, threads };
}

it("reaches its parent once across failures, lost acknowledgements, continuations and a steer, as in AgentOrchestration", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      result,
      fc.boolean(),
      fc.constantFrom("done" as const, "aborted" as const, "model_error" as const),
      fc.array(fault),
      async (wait, steer, end, retryNow, afterRetry, losses) => {
        const { add, flush, setCurrent, rows, signals, messages } = child();
        const trace: Array<Observation> = [];
        const observe = (action: string, params: Array<unknown>, retry?: boolean) => {
          const replies = [...messages.values()];
          trace.push({
            action,
            ...(params.length > 0 && { params }),
            state: {
              pending: rows.size,
              messages: messages.size,
              signals: signals.size,
              covered:
                signals.size +
                ["task:child", "msg:parent:1"].filter((id) =>
                  replies.some((text) => text.includes(id)),
                ).length,
              ...(retry !== undefined && { retry }),
            },
          });
        };
        const firstEnd = end === "withdrawn" && (wait || !steer) ? "aborted" : end;
        add("task:child", "parent", wait, firstEnd === "withdrawn" ? "aborted" : firstEnd, 1);
        observe("Start", [wait]);
        if (!wait && steer) {
          add("msg:parent:1", "parent", false, firstEnd, 1);
          observe("Steer", []);
        }
        observe("Settle", [firstEnd]);
        if (retryNow && (firstEnd === "aborted" || firstEnd === "model_error")) {
          setCurrent(false);
          const retry = await flush([]);
          observe("Continue", [], retry);
          setCurrent(true);
          add("task:child", "parent", wait, afterRetry, 2);
          if (!wait && steer) {
            add("msg:parent:1", "parent", false, afterRetry, 2);
          }
          observe("Settle", [afterRetry]);
        }
        const attempts = [...losses, "none", "none"] as const;
        for (const loss of attempts) {
          if (rows.size === 0) {
            break;
          }
          const retry = await flush([loss], new Set([...rows.keys()].slice(1)));
          if (loss === "request") {
            observe("RpcFailed", [], retry);
          } else {
            observe("Deliver", [loss === "none"], retry);
          }
        }
        assertConforms("AgentOrchestration", trace);
        expect(rows.size).toBe(0);
      },
    ),
  );
});

const recipient = fc.record({
  parent: fc.constantFrom("A", "B"),
  route: fc.constantFrom("async", "wait", "thread-a", "thread-b"),
});
const run = fc.record({
  end: fc.oneof(result, fc.constant("quiet")),
  operations: fc.array(recipient, { minLength: 1, maxLength: 6 }),
});

it("covers each operation at its own return address across overlapping deliveries, grouping only shared answers", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(run, { minLength: 1, maxLength: 5 }),
      fc.array(fault),
      async (runs, losses) => {
        const { add, flush, rows, messages, signals, threads } = child();
        const groups: Array<string> = [];
        const waiting: Array<string> = [];
        const posts: Array<string> = [];
        for (const [n, { end, operations }] of runs.entries()) {
          const addressed = new Map<string, Array<string>>();
          for (const [i, { parent, route }] of operations.entries()) {
            const id = `msg:${parent}:${n}-${i}`;
            const thread = route === "async" || route === "wait" ? undefined : route;
            add(id, parent, route === "wait", end, n, thread);
            if (route === "wait") {
              waiting.push(`${parent}/task:${id}/${id}/${id}`);
            } else if (end !== "quiet" || thread !== undefined) {
              const address = thread === undefined ? parent : `${parent}/${thread}`;
              const bucket = end === "withdrawn" ? `${address}:${id}` : address;
              addressed.set(bucket, [...(addressed.get(bucket) ?? []), id]);
            }
          }
          for (const [key, ids] of addressed) {
            const address = key.split(":")[0] ?? "";
            (address.includes("/") ? posts : groups).push(`${address}/${ids.join(",")}`);
          }
        }
        const faults = [...losses];
        const calls = await Promise.all([flush(faults), flush(faults)]);
        if (rows.size > 0) {
          expect(calls.at(-1)).toBe(true);
          expect(await flush([])).toBe(false);
        }
        expect(rows.size).toBe(0);
        expect([...signals].map(([key, answer]) => `${key}/${answer.operationId}`).sort()).toEqual(
          waiting.sort(),
        );
        expect(
          [...messages]
            .map(
              ([key, text]) => `${key.split("/")[0]}/${text.match(/msg:[AB]:\d+-\d+/g)?.join(",")}`,
            )
            .sort(),
        ).toEqual(groups.sort());
        expect(
          threads.map(({ channel, thread, ids }) => `${channel}/${thread}/${ids.join(",")}`).sort(),
        ).toEqual(posts.sort());
      },
    ),
  );
});
