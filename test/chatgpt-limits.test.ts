import { isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { createModels } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { providerWithHeaders } from "../src/claude-limits.ts";
import { modelProviders } from "../src/models.ts";
import { chatGptSignIn } from "./chatgpt.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** What a run gets, and hears of when to come back, from ChatGPT's answer `body`. */
async function ask(status: number, body: unknown) {
  vi.stubGlobal("fetch", async () =>
    typeof body === "string"
      ? new Response(body, { status, headers: { "content-type": "text/event-stream" } })
      : Response.json(body, { status }),
  );
  const provider = modelProviders().find(({ id }) => id === "openai-codex");
  if (provider === undefined) {
    throw new Error("There is no ChatGPT provider");
  }
  const models = createModels({ credentials: chatGptSignIn() });
  let retryAfter: string | undefined;
  models.setProvider(
    providerWithHeaders(provider, ({ headers }) => {
      retryAfter = headers["retry-after"];
    }),
  );
  const model = models.getModel("openai-codex", "gpt-6.3-astra");
  if (model === undefined) {
    throw new Error("There is no such model");
  }
  const context = { messages: [{ role: "user" as const, content: "hi", timestamp: 1 }] };
  const message = await models.completeSimple(model, context);
  return { said: message.errorMessage, retried: isRetryableAssistantError(message), retryAfter };
}

const inSeconds = (seconds: number) => Math.round(Date.now() / 1000) + seconds;

it("waits for a plan that is used up, until it resets", async () => {
  const error = {
    type: "usage_limit_reached",
    message: "The usage limit has been reached",
    plan_type: "pro",
    resets_at: inSeconds(2 * 3600),
  };
  const { said, retried, retryAfter } = await ask(429, { error });
  expect(said).toBe(
    "Rate limited: your ChatGPT plan (pro) is used up for now. It resets in about 2 hours.",
  );
  expect(retried).toBe(true);
  expect(Number(retryAfter)).toBeGreaterThan(7190);
});

it("doesn't call a brief throttle a plan that is used up", async () => {
  const error = { code: "rate_limit_exceeded", message: "Slow down." };
  expect(await ask(429, { error })).toMatchObject({
    said: "Rate limited: Slow down.",
    retried: true,
  });
  expect(await ask(429, "Too Many Requests")).toMatchObject({ retried: true });
});

it("doesn't wait for a model that the plan lacks", async () => {
  const error = { type: "usage_not_included", plan_type: "free" };
  expect(await ask(429, { error })).toEqual({
    said: "Your ChatGPT plan (free) doesn't include this model.",
    retried: false,
    retryAfter: undefined,
  });
});

it("waits too when the limit is reached in the middle of an answer", async () => {
  const error = { code: "usage_limit_reached", message: "The usage limit has been reached" };
  const event = `data: ${JSON.stringify({ type: "error", error })}\n\n`;
  expect(await ask(200, event)).toMatchObject({
    said: expect.stringContaining("Rate limited: "),
    retried: true,
  });
});

it("leaves other failures as they are", async () => {
  expect(await ask(400, { error: { message: "Unknown parameter" } })).toMatchObject({
    said: "Unknown parameter",
    retried: false,
  });
});
