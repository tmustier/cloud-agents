import { createModels } from "@earendil-works/pi-ai";
import type { Context, Credential } from "@earendil-works/pi-ai";
import { modelProviders } from "./models.ts";
import { textOf } from "./outcome.ts";
import { formatError } from "./parse.ts";

// agent-default (not a user rule): 2026-12-29 — Thomas chose no model for this. In a trial on 117 messages Opus 5.6 took
// about a second, and smaller models were wrong more often.
const SORTERS = ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"];
// agent-default (not a user rule): 2026-12-29 — room for a dozen parts and some thought.
const MAX_TOKENS = 4000;
// agent-default (not a user rule): 2026-12-29 — the slowest answer in the trial took 6 seconds.
const ASK_MS = 8000;

type Limits = { maxTokens: number; ms: number };

/** The first of `names` the owner is signed in to that answers, with what it said. */
export async function askModels(
  context: Context,
  names: ReadonlyArray<string>,
  credential: (provider: string) => Promise<Credential | undefined>,
  { maxTokens, ms }: Limits,
): Promise<{ text: string; model: string } | undefined> {
  const providers = modelProviders();
  for (const name of new Set(names)) {
    const [id = ""] = name.split("/");
    const modelId = name.slice(id.length + 1);
    const provider = providers.find((one) => one.id === id);
    const signIn = provider === undefined ? undefined : await credential(id);
    if (provider === undefined || signIn === undefined) {
      continue;
    }
    const own = async (key: string) => (key === id ? signIn : undefined);
    const models = createModels({
      credentials: { read: own, modify: own, list: async () => [], delete: async () => {} },
    });
    models.setProvider(provider);
    const model = models.getModel(id, modelId);
    if (model === undefined) {
      continue;
    }
    const failed = (why: string) =>
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.warn(JSON.stringify({ event: "sorter_failed", model: name, why }));
    try {
      const message = await models.completeSimple(model, context, {
        reasoning: "low",
        maxTokens,
        cacheRetention: "none",
        signal: AbortSignal.timeout(ms),
      });
      if (message.stopReason === "stop") {
        return { text: textOf(message), model: name };
      }
      failed(message.errorMessage ?? message.stopReason);
    } catch (error) {
      failed(formatError(error));
    }
  }
  return undefined;
}

export async function askSorter(
  context: Context,
  picked: string,
  credential: (provider: string) => Promise<Credential | undefined>,
): Promise<string | undefined> {
  const answer = await askModels(context, [...SORTERS, picked], credential, {
    maxTokens: MAX_TOKENS,
    ms: ASK_MS,
  });
  return answer?.text;
}
