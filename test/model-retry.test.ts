import { beforeEach, describe, expect, it } from "vite-plus/test";
import { HOLD_OUT_MS, ModelRetries, whyRetrying } from "../src/model-retry.ts";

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

function kv() {
  const kept = new Map<string, unknown>();
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as the storage it stands in for
    get: <T>(key: string) => kept.get(key) as T | undefined,
    put: (key: string, value: unknown) => void kept.set(key, value),
    delete: (key: string) => kept.delete(key),
  };
}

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

  it("comes back when the provider says, at most five minutes later, and not all at once", () => {
    retries.heard({ headers: { "retry-after": "40" } }, 0);
    expect(refuse(1)).toMatchObject({ baseDelayMs: 40_000, maxAgentDelayMs: 40_000 });
    retries.answered("1", LIMITED, 0, 1);
    expect(retries.policy(0).baseDelayMs).toBe(48_000);
    retries.heard({ headers: { "retry-after": "9000" } }, 0);
    expect(refuse(1)).toMatchObject({ enabled: true, baseDelayMs: 5 * MINUTE });
    retries.heard({ headers: {} }, 0);
    retries.answered("2", LIMITED, 0, 0);
    expect(retries.policy(0).baseDelayMs).toBe(2000);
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
