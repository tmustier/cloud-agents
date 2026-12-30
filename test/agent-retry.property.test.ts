import { createModels } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import { retryDelayMs } from "@earendil-works/pi-ai/utils/retry";
import { expect, it } from "vite-plus/test";
import { HOLD_OUT_MS, ModelRetries, whyRetrying } from "../src/model-retry.ts";
import { fc } from "./property.ts";
import { kv } from "./retry-storage.ts";

const start = Date.UTC(2026, 11, 31, 23, 59, 59);
const limited = { stopReason: "error", errorMessage: "429" } as const;
const failure = fc.oneof(
  fc
    .constantFrom("429", "Too Many Requests", "rate_limit_error")
    .map((errorMessage) => ({ errorMessage, why: "Rate limited" })),
  fc
    .constantFrom("529 overloaded", "Overloaded")
    .map((errorMessage) => ({ errorMessage, why: "Model overloaded" })),
  fc
    .constantFrom("500", "fetch failed", "502 req429", "503 5290")
    .map((errorMessage) => ({ errorMessage, why: undefined })),
);

it("gives ordinary errors the same retry budget however many refusals and restarts intervene", async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          failure,
          reopen: fc.boolean(),
          elapsed: fc.oneof(fc.nat(300_000), fc.constantFrom(HOLD_OUT_MS - 1, HOLD_OUT_MS)),
        }),
        { minLength: 8, maxLength: 40 },
      ),
      (steps) => {
        const storage = kv();
        let retries = new ModelRetries(storage);
        const budget = retries.policy(start).maxRetries;
        let errors = 0,
          first: number | undefined,
          now = start;
        for (const [attempt, step] of steps.entries()) {
          now += step.elapsed;
          const { why, errorMessage } = step.failure;
          retries.answered("pine", { stopReason: "error", errorMessage }, now);
          const policy = retries.policy(now);
          if (step.reopen) {
            retries = new ModelRetries(storage);
            expect(retries.policy(now)).toEqual(policy);
          }
          if (why === undefined) {
            errors++;
            expect(policy.maxRetries - attempt).toBe(budget - errors + 1);
            expect(policy.enabled).toBe(true);
          } else {
            first ??= now;
            expect(whyRetrying(errorMessage)).toBe(why);
            expect(policy.enabled).toBe(now - first < HOLD_OUT_MS);
            expect(policy.maxRetries).toBeGreaterThan(attempt);
            expect(retryDelayMs(policy, attempt + 1)).toBe(policy.baseDelayMs);
          }
        }
      },
    ),
  );
});

it("uses Retry-After for just the request that received it, even without a later HTTP response", async () => {
  await fc.assert(
    fc.property(
      fc.nat(86_400),
      fc.constantFrom("pine", "spruce"),
      fc.constantFrom("stop", "error", "aborted"),
      (seconds, task, stopReason) => {
        const storage = kv();
        const retries = new ModelRetries(storage);
        retries.heard({ headers: { "retry-after": String(seconds) } }, start);
        retries.answered("pine", { ...limited, stopReason }, start);
        retries.answered(task, limited, start, 0);
        const actual = retries.policy(start);
        const fresh = new ModelRetries(kv());
        fresh.answered("pine", { ...limited, stopReason }, start);
        fresh.answered(task, limited, start, 0);
        expect(actual).toEqual(fresh.policy(start));
      },
    ),
  );
});

it("makes the same decision for an HTTP date and seconds after receiving the headers", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 3, max: 86_400 }),
      fc.nat(3000),
      fc.double({ min: 0, max: 1, noNaN: true }),
      (seconds, lag, random) => {
        function policy(header: string) {
          const retries = new ModelRetries(kv());
          retries.heard({ headers: { "retry-after": header } }, start);
          retries.answered("pine", limited, start + lag, random);
          return retries.policy(start + lag);
        }
        const bySeconds = policy(String(seconds));
        expect(bySeconds.enabled).toBe(seconds * 1000 - lag < HOLD_OUT_MS);
        expect(policy(new Date(start + seconds * 1000).toUTCString())).toEqual(bySeconds);
      },
    ),
  );
});

it("ignores headers from a summary or a previous request that ends late", async () => {
  const faux = fauxProvider({ provider: "grove", models: [{ id: "fir" }] });
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 3, max: 299 }),
      fc.boolean(),
      async (seconds, summaryFirst) => {
        const retries = new ModelRetries(kv());
        const requests: Array<SimpleStreamOptions | undefined> = [];
        const wrapped = retries.wrap({
          ...faux.provider,
          streamSimple: (model, context, options) => {
            requests.push(options);
            return faux.provider.streamSimple(model, context);
          },
        });
        const model = faux.getModel();
        const models = createModels();
        models.setProvider(wrapped);
        const request = (summary: boolean) =>
          models.streamSimple(
            model,
            { messages: [] },
            { sessionId: "oak", cacheRetention: summary ? "none" : "long" },
          );
        faux.setResponses([
          fauxAssistantMessage("a"),
          fauxAssistantMessage("b"),
          fauxAssistantMessage("c"),
        ]);
        await request(false).result();
        await request(true).result();
        await request(false).result();
        const before = Date.now();
        for (const i of summaryFirst ? [1, 2, 0] : [0, 2, 1]) {
          await requests[i]?.onResponse?.(
            { status: 429, headers: { "retry-after": i === 2 ? String(seconds) : "99999" } },
            model,
          );
        }
        const after = Date.now();
        retries.answered("pine", limited, after, 0);
        const policy = retries.policy(after);
        expect(policy.enabled).toBe(true);
        expect(policy.baseDelayMs).toBeGreaterThanOrEqual(seconds * 1000 - (after - before));
        expect(policy.baseDelayMs).toBeLessThanOrEqual(seconds * 1000);
      },
    ),
  );
});
