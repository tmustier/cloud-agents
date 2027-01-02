import { createProvider, envApiKeyAuth } from "@earendil-works/pi-ai";
import type {
  Api,
  Model,
  ModelsStoreEntry,
  Provider,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { formatError, isJsonObject } from "./parse.ts";
import type { JsonObject } from "@earendil-works/pi-durable";

const APIS = {
  "openai-completions": openAICompletionsApi,
  "openai-responses": openAIResponsesApi,
  "anthropic-messages": anthropicMessagesApi,
} satisfies { [api: string]: () => ProviderStreams };

export type CustomApi = keyof typeof APIS;

export type CustomProvider = {
  id: string;
  name: string;
  baseUrl: string;
  api: CustomApi;
  models?: Array<string>;
};

export type OwnProviders = {
  custom: Array<CustomProvider>;
  catalogues: { [provider: string]: ModelsStoreEntry };
  allowed: { [provider: string]: Array<string> };
  /** The providers its owner is signed in to, which are the ones an agent loads. One kept before 2 January 2027 has none. */
  signedIn?: Array<string>;
};

export const NO_PROVIDERS: OwnProviders = { custom: [], catalogues: {}, allowed: {} };

const CUSTOM = "custom-";

// agent-default (not a user rule): 2026-12-27 — what Pi assumes of a model in models.json that doesn't say.
const ASSUMED = { contextWindow: 128_000, maxTokens: 16_384 };

const CUSTOM_APIS: ReadonlyArray<CustomApi> = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
];

export function readCustomProvider(given: JsonObject): CustomProvider | { error: string } {
  const { name, baseUrl, models } = given;
  const api = CUSTOM_APIS.find((one) => one === given["api"]);
  if (typeof name !== "string" || name.trim() === "") {
    return { error: "name is required" };
  }
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  if (slug === "") {
    return { error: "The name needs a letter or a digit." };
  }
  if (typeof baseUrl !== "string" || !URL.canParse(baseUrl) || !baseUrl.startsWith("https://")) {
    return { error: "The address must start with https://." };
  }
  if (api === undefined) {
    return { error: `api must be one of ${CUSTOM_APIS.join(", ")}` };
  }
  if (
    models !== undefined &&
    !(Array.isArray(models) && models.every((id) => typeof id === "string"))
  ) {
    return { error: "models must be a list of names" };
  }
  const named = (models ?? []).map((id) => id.trim()).filter((id) => id !== "");
  return {
    id: `${CUSTOM}${slug}`,
    name: name.trim(),
    baseUrl: baseUrl.replace(/\/+$/, ""),
    api,
    ...(named.length > 0 && { models: named }),
  };
}

const numberIn = (of: JsonObject, ...names: ReadonlyArray<string>): number | undefined =>
  names.map((name) => Number(of[name])).find((value) => value > 0);

function modelOf({ id: provider, api, baseUrl }: CustomProvider, listed: JsonObject): Model<Api> {
  const id = String(listed["id"]);
  const name = listed["display_name"] ?? listed["name"];
  const contextWindow =
    numberIn(listed, "context_length", "context_window", "max_model_len", "max_input_tokens") ??
    ASSUMED.contextWindow;
  const takes = listed["supported_parameters"];
  return {
    id,
    name: typeof name === "string" ? name : id,
    api,
    provider,
    baseUrl,
    reasoning: Array.isArray(takes) && takes.includes("reasoning"),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: Math.min(
      numberIn(listed, "max_output_tokens", "max_tokens") ?? ASSUMED.maxTokens,
      contextWindow,
    ),
  };
}

async function listModels(
  of: CustomProvider,
  key: string | undefined,
  signal: AbortSignal,
): Promise<Array<Model<Api>>> {
  const isAnthropic = of.api === "anthropic-messages";
  const response = await fetch(`${of.baseUrl}${isAnthropic ? "/v1/models" : "/models"}`, {
    headers: {
      accept: "application/json",
      // A Worker sends no User-Agent of its own, and some servers reject a request without one.
      "user-agent": "cloud-agents",
      ...(isAnthropic
        ? { "x-api-key": key ?? "", "anthropic-version": "2023-06-01" }
        : { authorization: `Bearer ${key ?? ""}` }),
    },
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${of.name} answered ${response.status} when asked for its models.`);
  }
  const answer: unknown = await response.json().catch(() => undefined);
  const listed = isJsonObject(answer) && Array.isArray(answer["data"]) ? answer["data"] : [];
  return listed
    .filter(isJsonObject)
    .filter(({ id }) => typeof id === "string" && id !== "")
    .map((model) => modelOf(of, model));
}

export function customProvider(of: CustomProvider): Provider {
  const { id, name, baseUrl, api, models } = of;
  return createProvider<Api>({
    id,
    name,
    baseUrl,
    auth: { apiKey: envApiKeyAuth(`${name} API key`, []) },
    models: (models ?? []).map((model) => modelOf(of, { id: model })),
    ...(models === undefined && {
      fetchModels: ({ credential, signal }) =>
        listModels(of, credential?.type === "api_key" ? credential.key : undefined, signal),
    }),
    api: APIS[api](),
  });
}

export async function withOwn(
  providers: ReadonlyArray<Provider>,
  { custom, catalogues, allowed }: OwnProviders,
): Promise<Array<Provider>> {
  return Promise.all(
    [...providers, ...custom.map(customProvider)].map(async (provider) => {
      const stored = catalogues[provider.id];
      if (stored !== undefined) {
        await provider.refreshModels?.({
          stored,
          allowNetwork: false,
          signal: new AbortController().signal,
          publish: async ({ update }) => {
            update?.();
            return true;
          },
        });
      }
      const only = allowed[provider.id];
      if (only === undefined) {
        return provider;
      }
      const ids = new Set(only);
      return { ...provider, getModels: () => provider.getModels().filter(({ id }) => ids.has(id)) };
    }),
  );
}

export async function ownProvidersFrom(
  ask: () => Promise<OwnProviders>,
  last = NO_PROVIDERS,
): Promise<OwnProviders> {
  try {
    return await ask();
  } catch (error) {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.error(JSON.stringify({ event: "own_providers_unread", error: formatError(error) }));
    return last;
  }
}
