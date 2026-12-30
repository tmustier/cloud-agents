import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { CompactionTask, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import type { CommitChange } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import { decideRetryRecovery } from "../src/agent-retry-now.ts";
import {
  AfterFailedRun,
  CLEAN_MODEL_RETRY,
  CONTINUE_INBOX,
  HOLD_OUT_MS,
  ModelRetries,
  readModelRetryState,
  retryPolicyOf,
  transitionInboxHold,
  transitionModelRetry,
  writeModelRetryState,
} from "../src/model-retry.ts";
import {
  INITIAL_RUN_CONTROL_STORAGE,
  isAgentStopped,
  pendingAdmissionOf,
  readRunControlStorage,
  RunControl,
  transitionRunControlStorage,
  writeRunControlStorage,
} from "../src/run-control.ts";
import type { Admission, RunControlStorageEvent } from "../src/run-control.ts";
import { fc } from "./property.ts";

function memoryKv() {
  const map = new Map<string, unknown>();
  return {
    map,
    kv: {
      get: <T>(key: string) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
        map.get(key) as T | undefined,
      put: (key: string, value: unknown) => {
        map.set(key, structuredClone(value));
      },
      delete: (key: string) => map.delete(key),
    } satisfies Pick<SyncKvStorage, "get" | "put" | "delete">,
  };
}

function makeAdmission(operationId: string): Admission {
  return {
    operationId,
    byOwner: true,
    owner: "owner-1",
    source: "user",
    text: `Hello ${operationId}`,
    closed: [],
  };
}

type TaskChangeValue = Extract<CommitChange, { type: "task" }>["value"];
type JsonTaskId = TaskChangeValue["id"];
type JsonTaskOutcome = Extract<TaskChangeValue["state"], { status: "terminal" }>["outcome"];

function taskId(n: number): JsonTaskId {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- TaskId is a branded number in pi-durable.
  return n as JsonTaskId;
}

function compactionChange(
  id: number,
  owner: number,
  status: "failed" | "emptyOverflow" | "completed",
): CommitChange {
  const outcome: JsonTaskOutcome =
    status === "failed"
      ? { status: "failed", error: { message: "boom" } }
      : status === "emptyOverflow"
        ? { status: "completed", result: {} }
        : { status: "completed", result: { entryId: 42 } };
  return {
    type: "task",
    value: {
      id: taskId(id),
      conversationId: ROOT_CONVERSATION_ID,
      kind: CompactionTask.definition.name,
      version: 1,
      owner: taskId(owner),
      background: false,
      abortRequested: false,
      input: { reason: status === "emptyOverflow" ? "overflow" : "threshold" },
      state: { status: "terminal", outcome },
    },
  };
}

function runTerminalChange(id: number): CommitChange {
  return {
    type: "task",
    value: {
      id: taskId(id),
      conversationId: ROOT_CONVERSATION_ID,
      kind: "pi.generation",
      version: 1,
      background: false,
      abortRequested: false,
      input: {},
      state: {
        status: "terminal",
        outcome: { status: "failed", error: { message: "stopped" } },
      },
    },
  };
}

describe("RunControl", () => {
  it("lazily migrates legacy stopped and admitting KV keys into runControl", () => {
    const { map, kv } = memoryKv();
    const admission = makeAdmission("op-legacy");
    map.set("stopped", true);
    map.set("admitting", admission);

    expect(isAgentStopped(kv)).toBe(true);
    expect(pendingAdmissionOf(kv)).toEqual(admission);
    expect(readRunControlStorage(kv)).toEqual({ stopped: true, admitting: admission });

    const control = new RunControl(kv);
    control.applyStorage({ kind: "commitAdmission" });

    expect(map.has("stopped")).toBe(false);
    expect(map.has("admitting")).toBe(false);
    expect(map.get("runControl")).toEqual(INITIAL_RUN_CONTROL_STORAGE);
    expect(control.stopped).toBe(false);
    expect(control.pendingAdmission).toBeUndefined();
  });

  it("serializes operations and recovers Pi cleanup without DO eviction after a failed stop or retry", async () => {
    const { kv } = memoryKv();
    const control = new RunControl(kv);
    const events: Array<string> = [];

    // Failed stop sets needsRecovery even though admitting KV is empty.
    await expect(
      control.serialize(
        async () => {
          events.push("recover-1");
        },
        async () => {
          control.enter({ kind: "stopping", by: "owner-1" });
          try {
            throw new Error("recordStop failed");
          } finally {
            control.leave(true);
          }
        },
      ),
    ).rejects.toThrow("recordStop failed");

    expect(control.phase).toEqual({ kind: "idle" });
    expect(control.needsRecovery).toBe(true);

    // If recovery itself throws, needsRecovery stays armed for the next call.
    await expect(
      control.serialize(
        async () => {
          events.push("recover-fail");
          throw new Error("transient recover error");
        },
        async () => {
          events.push("should-not-run");
        },
      ),
    ).rejects.toThrow("transient recover error");

    expect(control.needsRecovery).toBe(true);

    // Next serialized operation runs recovery first, clears needsRecovery, then runs work.
    await control.serialize(
      async () => {
        events.push("recover-ok");
      },
      async () => {
        events.push("work-ok");
      },
    );

    expect(control.needsRecovery).toBe(false);
    expect(events).toEqual(["recover-fail", "recover-ok", "work-ok"]);
  });

  it("enforces mutual exclusion on enter and suppresses reconcile strictly while retrying", () => {
    const { kv } = memoryKv();
    const control = new RunControl(kv);

    expect(control.suppressesReconcile).toBe(false);
    control.enter({ kind: "retrying" });
    expect(control.suppressesReconcile).toBe(true);
    control.updateRetrying("retry:1");
    expect(control.phase).toEqual({ kind: "retrying", operationId: "retry:1" });
    expect(() => control.enter({ kind: "stopping", by: "owner-1" })).toThrow(
      /RunControl cannot enter stopping while in retrying/,
    );
    control.leave(false);
    expect(control.suppressesReconcile).toBe(false);
    expect(control.needsRecovery).toBe(false);
  });

  it("round-trips transitionRunControlStorage through KV for any event sequence", async () => {
    const eventArb: fc.Arbitrary<RunControlStorageEvent> = fc.oneof(
      fc
        .string({ minLength: 1, maxLength: 8 })
        .map((id) => ({ kind: "beginAdmission" as const, admission: makeAdmission(id) })),
      fc.constant({ kind: "commitAdmission" as const }),
      fc.constant({ kind: "discardAdmission" as const }),
      fc.constant({ kind: "markStopped" as const }),
      fc.constant({ kind: "clearStopped" as const }),
    );

    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 25 }), (events) => {
        const { kv } = memoryKv();
        const control = new RunControl(kv);
        let expected = INITIAL_RUN_CONTROL_STORAGE;
        for (const event of events) {
          expected = transitionRunControlStorage(expected, event);
          const actual = control.applyStorage(event);
          expect(actual).toEqual(expected);
          expect(readRunControlStorage(kv)).toEqual(expected);
        }
        writeRunControlStorage(kv, expected);
        expect(readRunControlStorage(kv)).toEqual(expected);
      }),
    );
  });
});

describe("decideRetryRecovery", () => {
  it("matches the exact truth table across all 16 input combinations", () => {
    const booleans = [false, true] as const;
    for (const admitted of booleans) {
      for (const previousTaskAborted of booleans) {
        for (const failedMatchesPrevious of booleans) {
          for (const runActive of booleans) {
            const actual = decideRetryRecovery({
              admitted,
              previousTaskAborted,
              failedMatchesPrevious,
              runActive,
            });
            const expected = admitted
              ? "alreadyAdmitted"
              : previousTaskAborted && failedMatchesPrevious && !runActive
                ? "submitContinue"
                : "discard";
            expect(actual).toBe(expected);
          }
        }
      }
    }
  });
});

describe("ModelRetryState and ModelRetries", () => {
  it("lazily migrates legacy refusals KV entries and deletes the legacy key on write", () => {
    const { map, kv } = memoryKv();
    map.set("refusals", {
      task: "t1",
      since: 1000,
      times: 2,
      waitMs: 8000,
      until: 9000,
    });

    expect(readModelRetryState(kv)).toEqual({
      kind: "holdingOut",
      task: "t1",
      since: 1000,
      times: 2,
      waitMs: 8000,
      until: 9000,
    });

    writeModelRetryState(kv, CLEAN_MODEL_RETRY);
    expect(map.has("refusals")).toBe(false);
    expect(map.has("modelRetry")).toBe(false);

    map.set("refusals", { task: "t2", since: 2000, times: 3 });
    expect(readModelRetryState(kv)).toEqual({
      kind: "ordinaryAfterRefusal",
      task: "t2",
      since: 2000,
      times: 3,
    });
  });

  it("transitions cleanly across refusal holdout, ordinary errors, holdout expiry, and new tasks", () => {
    let state = transitionModelRetry(CLEAN_MODEL_RETRY, {
      task: "task-1",
      error: "429 Too Many Requests",
      now: 10_000,
      random: 0,
    });
    expect(state).toEqual({
      kind: "holdingOut",
      task: "task-1",
      since: 10_000,
      times: 1,
      waitMs: 2000,
    });
    expect(retryPolicyOf(state, 10_000)).toEqual({
      enabled: true,
      maxRetries: Number.MAX_SAFE_INTEGER,
      baseDelayMs: 2000,
      maxAgentDelayMs: 2000,
    });
    // Holdout expires once now - since >= HOLD_OUT_MS.
    expect(retryPolicyOf(state, 10_000 + HOLD_OUT_MS).enabled).toBe(false);

    // Ordinary failure after a refusal preserves refusal count in ordinaryAfterRefusal.
    state = transitionModelRetry(state, {
      task: "task-1",
      error: "500 Internal Server Error",
      now: 15_000,
      random: 0,
    });
    expect(state).toEqual({
      kind: "ordinaryAfterRefusal",
      task: "task-1",
      since: 10_000,
      times: 1,
    });
    expect(retryPolicyOf(state, 15_000)).toEqual({
      enabled: true,
      maxRetries: 6,
      baseDelayMs: 2000,
    });

    // A success resets to clean.
    state = transitionModelRetry(state, { task: "task-1", now: 16_000, random: 0 });
    expect(state).toEqual(CLEAN_MODEL_RETRY);
  });

  it("ignores stale onResponse headers from a superseded request", async () => {
    const { kv } = memoryKv();
    const retries = new ModelRetries(kv);
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
    faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
    const base = faux.provider;
    const model = faux.getModel();
    const callbacks: Array<() => void> = [];

    const models = createModels();
    models.setProvider(
      retries.wrap({
        ...base,
        streamSimple: (m, ctx, options) => {
          if (options?.onResponse) {
            const cb = options.onResponse;
            callbacks.push(() => {
              void cb({ status: 429, headers: { "retry-after": "120" } }, m);
            });
          }
          return base.streamSimple(m, ctx, options);
        },
      }),
    );

    // Start request 1, then request 2 supersedes it before request 1's response arrives.
    const first = models.streamSimple(model, {
      messages: [{ role: "user", content: "one", timestamp: 1 }],
    });
    const second = models.streamSimple(model, {
      messages: [{ role: "user", content: "two", timestamp: 2 }],
    });
    await Promise.all([first.result(), second.result()]);

    // Late retry-after from request 1 must be ignored.
    callbacks[0]?.();
    retries.answered("task-a", { stopReason: "error", errorMessage: "429 rate limit" }, 100_000, 0);
    expect(retries.policy(100_000).baseDelayMs).toBe(2000);
  });
});

describe("InboxHoldState and AfterFailedRun", () => {
  it("is order-independent when compaction failure and run terminal arrive in the same commit", () => {
    const failedCompaction = compactionChange(10, 1, "failed");
    const runEnded = runTerminalChange(1);

    expect(
      transitionInboxHold(CONTINUE_INBOX, {
        kind: "commitObserved",
        changes: [failedCompaction, runEnded],
      }),
    ).toEqual(CONTINUE_INBOX);

    expect(
      transitionInboxHold(CONTINUE_INBOX, {
        kind: "commitObserved",
        changes: [runEnded, failedCompaction],
      }),
    ).toEqual(CONTINUE_INBOX);
  });

  it("holds inbox on failed or empty-overflow compaction until model answers or owning run ends", () => {
    const after = new AfterFailedRun();
    expect(after.policy()).toBe("continue");

    after.observe([compactionChange(20, 5, "emptyOverflow")]);
    expect(after.state).toEqual({ kind: "keep", blockedRun: taskId(5) });
    expect(after.policy()).toBe("keep");

    // Unrelated run completing does not release hold.
    after.observe([runTerminalChange(6)]);
    expect(after.policy()).toBe("keep");

    // Model answering releases hold.
    after.modelAnswered();
    expect(after.policy()).toBe("continue");

    // Failed compaction holds until owning run terminates.
    after.observe([compactionChange(21, 7, "failed")]);
    expect(after.policy()).toBe("keep");
    after.observe([runTerminalChange(7)]);
    expect(after.policy()).toBe("continue");
  });
});
