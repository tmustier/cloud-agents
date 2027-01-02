import { createModels } from "@earendil-works/pi-ai";
import type { Context, Credential } from "@earendil-works/pi-ai";
import { ANTIGRAVITY } from "./antigravity/sign-in.ts";
import { defaultModelOf, modelProviders } from "./models.ts";
import { textOf } from "./outcome.ts";
import { withOwn } from "./own-providers.ts";
import type { OwnProviders } from "./own-providers.ts";
import { formatError } from "./parse.ts";
import type { ModelOption } from "./protocol.ts";

// agent-default (not a user rule): 2027-01-02 — of nine models, eight sorted a message within 8 seconds; one that always
// thinks hard took 36. The page waits 60 seconds for an answer.
const ASK_MS = 50_000;

type Limits = { maxTokens?: number; ms: number };

export type ModelHost = {
  providers: (only: string) => Promise<OwnProviders>;
  credential: (provider: string) => Promise<Credential | undefined>;
};

/** The first of `names` the owner is signed in to that answers, with what it said. */
export async function askModels(
  context: Context,
  names: ReadonlyArray<string>,
  host: ModelHost,
  { maxTokens, ms }: Limits,
): Promise<{ text: string; model: string } | undefined> {
  for (const name of new Set(names)) {
    const [id = ""] = name.split("/");
    const modelId = name.slice(id.length + 1);
    const signIn = await host.credential(id);
    if (signIn === undefined) {
      continue;
    }
    const provider = (await withOwn(await modelProviders([id]), await host.providers(id))).find(
      (one) => one.id === id,
    );
    if (provider === undefined) {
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
        ...(maxTokens !== undefined && { maxTokens }),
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

const isDirect = (model: string): boolean => !model.startsWith(`${ANTIGRAVITY}/`);

/** The model that sorts: the picked one, or the default of the others for Antigravity, which only runs as an agent. */
export async function sorterOf(
  picked: string,
  offered: () => Promise<ReadonlyArray<ModelOption>>,
): Promise<string | undefined> {
  return isDirect(picked)
    ? picked
    : defaultModelOf((await offered()).filter(({ id }) => isDirect(id)))?.model;
}

export async function askSorter(
  context: Context,
  picked: string,
  host: ModelHost & { offered: () => Promise<ReadonlyArray<ModelOption>> },
): Promise<string | undefined> {
  const model = await sorterOf(picked, host.offered);
  const answer =
    model === undefined ? undefined : await askModels(context, [model], host, { ms: ASK_MS });
  return answer?.text;
}
