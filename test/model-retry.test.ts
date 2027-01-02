import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import {
  GenerationTask,
  Harness,
  LiveDoc,
  MemoryStorage,
  ROOT_CONVERSATION_ID,
  createRegistry,
  defineExtension,
  hook,
} from "@earendil-works/pi-durable";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { failedRun } from "../src/replies.ts";
import { AfterFailedRun, HOLD_OUT_MS, ModelRetries, whyRetrying } from "../src/model-retry.ts";
import { kv } from "./retry-storage.ts";

const LIMITED = {
  stopReason: "error" as const,
  errorMessage:
    '429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."},"request_id":"req_1"}',
};
const OVERLOADED = {
  stopReason: "error" as const,
  errorMessage: '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
};
const BROKEN = { stopReason: "error" as const, errorMessage: "500 Internal server error" };
const ANSWERED = { stopReason: "stop" as const };
const MINUTE = 60_000;

describe("when a model is asked again", () => {
  let retries = new ModelRetries(kv());

  const refuse = (times: number, now = 0) => {
    for (let time = 0; time < times; time++) {
      retries.answered("1", LIMITED, now, 0);
    }
    return retries.policy(now);
  };

  beforeEach(() => {
    retries = new ModelRetries(kv());
  });

  it("gives up on a failure that may be the request's own after five more tries", () => {
    retries.answered("1", BROKEN, 0);
    expect(retries.policy(0)).toMatchObject({ enabled: true, maxRetries: 5, baseDelayMs: 2000 });
  });

  it("waits longer each time a provider refuses, up to five minutes", () => {
    const waits = Array.from({ length: 10 }, () => refuse(1).baseDelayMs / 1000);
    expect(waits).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
    retries.answered("2", OVERLOADED, 0, 0);
    expect(retries.policy(0)).toMatchObject({ enabled: true, baseDelayMs: 2000 });
  });

  it("comes back once, when the provider says, and not all at the same moment", () => {
    retries.heard({ headers: { "retry-after": "40" } }, 0);
    expect(refuse(1)).toMatchObject({ baseDelayMs: 40_000, maxAgentDelayMs: 40_000 });
    retries.heard({ headers: { "retry-after": "40" } }, 0);
    retries.answered("1", LIMITED, 0, 1);
    expect(retries.policy(0).baseDelayMs).toBe(48_000);
    retries.heard({ headers: { "retry-after": "9000" } }, 0);
    expect(refuse(1)).toMatchObject({ enabled: true, baseDelayMs: 150 * MINUTE });
    retries.heard({ headers: { "retry-after": "9000" } }, 0);
    retries.answered("1", LIMITED, 0, 1);
    expect(retries.policy(0).baseDelayMs).toBe(151 * MINUTE);
    retries.heard({ headers: {} }, 0);
    retries.answered("2", LIMITED, 0, 0);
    expect(retries.policy(0).baseDelayMs).toBe(2000);
  });

  it("knows a wait for a reset from one whose end nobody named", () => {
    refuse(1);
    expect(retries.waitsForReset).toBe(false);
    retries.heard({ headers: { "retry-after": "9000" } }, 0);
    refuse(1);
    expect(retries.waitsForReset).toBe(true);
    retries.answered("1", ANSWERED, 0);
    expect(retries.waitsForReset).toBe(false);
  });

  it("holds out for hours, counted from the first refusal of the same request", () => {
    expect(refuse(1).maxRetries).toBeGreaterThan(1000);
    expect(refuse(1, HOLD_OUT_MS - 1).enabled).toBe(true);
    expect(refuse(1, HOLD_OUT_MS).enabled).toBe(false);
    retries.answered("2", LIMITED, HOLD_OUT_MS, 0);
    expect(retries.policy(HOLD_OUT_MS).enabled).toBe(true);
  });

  it("tells the owner at once when the provider takes no request for longer than that", () => {
    retries.heard({ headers: { "retry-after": String(3 * 24 * 3600) } }, 0);
    expect(refuse(1).enabled).toBe(false);
  });

  it("doesn't count refusals against another failure, and forgets them after an answer", () => {
    refuse(40);
    retries.answered("1", BROKEN, 0);
    expect(retries.policy(0)).toMatchObject({ maxRetries: 45, baseDelayMs: 2000 });
    retries.answered("1", ANSWERED, 0);
    expect(retries.policy(0).maxRetries).toBe(5);
  });

  it("says why in a few words", () => {
    expect(whyRetrying(LIMITED.errorMessage)).toBe("Rate limited");
    expect(whyRetrying(OVERLOADED.errorMessage)).toBe("Model overloaded");
    expect(whyRetrying(BROKEN.errorMessage)).toBe("500 Internal server error");
  });
});

describe("after a failed run", () => {
  it("keeps queued messages instead of looping when blocking compaction fails", async () => {
    const afterFailedRun = new AfterFailedRun();
    const seenMaxTokens: Array<number | undefined> = [];
    let compactions = 0;
    let firstTurnDone = false;
    const faux = fauxProvider({
      provider: "faux",
      models: [{ id: "small", contextWindow: 1000, maxTokens: 500 }],
    });
    const base = faux.provider;
    const models = createModels();
    models.setProvider({
      ...base,
      streamSimple: (model, context, options) => {
        if (options?.cacheRetention === "none") {
          compactions++;
          seenMaxTokens.push(options.maxTokens);
        }
        return base.streamSimple(model, context, options);
      },
    });
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "after-failed-run-test",
        hooks: [
          hook(GenerationTask, {
            afterResponse: () => {
              afterFailedRun.modelAnswered();
            },
          }),
        ],
      }),
    );
    const pi = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        settings: () => ({
          retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
          steeringMode: "all",
          compaction: {
            enabled: true,
            reserveTokens: 200,
            keepRecentTokens: 1,
            backgroundTokens: 0,
          },
          afterFailedRun: afterFailedRun.policy(),
        }),
      },
      BACKGROUND_CONTEXT,
    );
    pi.observeCommits({
      advance: ({ changes }) => afterFailedRun.observe(changes),
      end: () => {},
    });
    const model = faux.getModel();
    const conversation = await pi.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });

    const firstReply = fauxAssistantMessage("ok");
    const truncatedSummary: AssistantMessage = {
      ...fauxAssistantMessage("partial"),
      stopReason: "length",
    };
    faux.setResponses([
      () => {
        firstTurnDone = true;
        return firstReply;
      },
      truncatedSummary,
      truncatedSummary,
      truncatedSummary,
    ]);

    await conversation.submit({ type: "input", content: "x".repeat(3200) }, BACKGROUND_CONTEXT);
    await conversation.waitForIdle(BACKGROUND_CONTEXT);
    expect(firstTurnDone).toBe(true);

    // Next message crosses the blocking threshold (910 > 1000 - 200); queue two more behind it.
    const second = await conversation.submit(
      { type: "input", content: "second" },
      BACKGROUND_CONTEXT,
    );
    const third = await conversation.submit(
      { type: "input", content: "third", whenBusy: "steer", onAbort: "keep" },
      BACKGROUND_CONTEXT,
    );
    const fourth = await conversation.submit(
      { type: "input", content: "fourth", whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    await conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect(compactions).toBe(1);
    expect(seenMaxTokens).toEqual([undefined]);
    const live = await pi.snapshot(LiveDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT);
    expect(live?.runFailure?.detail).toContain("Compaction failed:");
    expect((await second.status(BACKGROUND_CONTEXT)).status).toBe("unanswered");
    expect((await third.status(BACKGROUND_CONTEXT)).status).toBe("queued");
    expect((await fourth.status(BACKGROUND_CONTEXT)).status).toBe("queued");
    await pi.close(BACKGROUND_CONTEXT);
  });

  it("still continues to queued messages after an ordinary model error", async () => {
    const afterFailedRun = new AfterFailedRun();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux" }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "after-failed-run-test",
        hooks: [
          hook(GenerationTask, {
            afterResponse: () => {
              afterFailedRun.modelAnswered();
            },
          }),
        ],
      }),
    );
    const pi = await Harness.open(
      new MemoryStorage(),
      {
        models,
        registry,
        settings: () => ({
          retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
          afterFailedRun: afterFailedRun.policy(),
        }),
      },
      BACKGROUND_CONTEXT,
    );
    const failed = new Set<number>();
    pi.observeCommits({
      advance: ({ changes }) => {
        afterFailedRun.observe(changes);
        for (const id of failedRun(changes)?.inputs ?? []) {
          failed.add(id);
        }
      },
      end: () => {},
    });
    const model = faux.getModel();
    const conversation = await pi.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: model.provider, modelId: model.id } },
    });

    const badRequest: AssistantMessage = {
      ...fauxAssistantMessage(""),
      stopReason: "error",
      errorMessage: "400 invalid_request_error",
    };
    faux.setResponses([badRequest, fauxAssistantMessage("recovered")]);

    const first = await conversation.submit({ type: "input", content: "bad" }, BACKGROUND_CONTEXT);
    const next = await conversation.submit(
      { type: "input", content: "good", whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    await conversation.waitForIdle(BACKGROUND_CONTEXT);

    expect((await first.status(BACKGROUND_CONTEXT)).status).toBe("unanswered");
    expect((await next.status(BACKGROUND_CONTEXT)).status).toBe("done");
    expect([...failed]).toEqual([first.id]);
    await pi.close(BACKGROUND_CONTEXT);
  });
});
