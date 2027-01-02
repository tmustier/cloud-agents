import {
  createModels,
  getOpenCodeSessionHeaders,
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import type {
  Api,
  Credential,
  ImageContent,
  Model,
  ModelThinkingLevel,
  Provider,
  Usage,
} from "@earendil-works/pi-ai";
import { DirectPictures } from "./direct-pictures";
import { fetchWithImages } from "./images";
import { OUTSIDE_TEXT } from "./agent-rules";
import { searchModel, searchQuery, webSearch } from "./web-search";
import type { SearchQuery, Source } from "./web-search";
import { modelProviders, parseThinking } from "./models";
import { withOwn } from "./own-providers";
import type { OwnProviders } from "./own-providers";
import { isJsonObject, tryParseJsonObject } from "./parse";
import { limitsIn } from "./plan-limits";
import type { PlanLimits } from "./plan-limits";

interface DirectCall {
  model: string;
  prompt: string;
  images: Array<ImageContent>;
  uploads?: DirectPictures;
  thinking?: ModelThinkingLevel;
  maxTokens?: number;
}

interface DirectHost {
  providers(only?: string): Promise<OwnProviders>;
  credential(provider: string): Promise<Credential | undefined>;
  allowed(host: string): boolean;
  record(model: { provider: string; id: string }, usage: Usage, limits?: PlanLimits): void;
}

const fields = new Set(["model", "prompt", "images", "thinking", "maxTokens"]);

function parseCall(value: unknown, uploads?: DirectPictures): DirectCall | string {
  if (!isJsonObject(value) || Object.keys(value).some((key) => !fields.has(key))) {
    return "Expected JSON with model, prompt and optional images, thinking and maxTokens.";
  }
  const { model, prompt, images = [], maxTokens } = value;
  if (typeof model !== "string" || !/^[^/]+\/.+/.test(model) || typeof prompt !== "string") {
    return "Expected model (provider/name) and prompt (text).";
  }
  const thinking = parseThinking(value["thinking"]);
  if (value["thinking"] !== undefined && thinking === undefined) {
    return "Unknown thinking level.";
  }
  if (
    maxTokens !== undefined &&
    (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens <= 0)
  ) {
    return "maxTokens must be a positive integer.";
  }
  if (!Array.isArray(images)) {
    return "Expected an array of images.";
  }
  const pictures: Array<ImageContent> = [];
  for (const image of images) {
    const { data, mimeType, bytes } = isJsonObject(image) ? image : {};
    if (typeof mimeType !== "string" || !/^image\/(?:jpeg|png|gif|webp)$/.test(mimeType)) {
      return "Expected image/jpeg, image/png, image/gif or image/webp.";
    }
    if (uploads) {
      if (
        typeof bytes !== "number" ||
        !Number.isSafeInteger(bytes) ||
        bytes <= 0 ||
        data !== undefined
      ) {
        return "Expected a byte count for each picture.";
      }
      pictures.push({ type: "image", mimeType, data: uploads.add(bytes) });
      continue;
    }
    if (
      typeof data !== "string" ||
      !data ||
      data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ) {
      return "Expected base64 image data.";
    }
    pictures.push({ type: "image", data, mimeType });
  }
  if (uploads && (!uploads.valid || model.startsWith("amazon-bedrock/"))) {
    return "Expected a matching binary image upload for a provider that supports streaming.";
  }
  return {
    model,
    ...(uploads && { uploads }),
    prompt,
    images: pictures,
    ...(thinking && { thinking }),
    ...(maxTokens && { maxTokens }),
  };
}

function describe(model: Model<Api>) {
  return {
    id: `${model.provider}/${model.id}`,
    images: model.input.includes("image"),
    thinking: getSupportedThinkingLevels(model),
    maxTokens: model.maxTokens,
  };
}

function json(
  body:
    | { models: Array<ReturnType<typeof describe>> }
    | { error: string; status?: number }
    | {
        model: string;
        stopReason: string;
        usage: Usage;
        limits: PlanLimits | undefined;
        text?: string;
        sources?: Array<Source>;
        error?: ReturnType<typeof tryParseJsonObject> | string;
        status?: number;
        retryAfter?: string | undefined;
      },
  status = 200,
  retryAfter?: string,
) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store", ...(retryAfter && { "retry-after": retryAfter }) },
  });
}

export async function directModel(request: Request, host: DirectHost): Promise<Response> {
  if (request.method !== "POST" && request.method !== "GET") {
    return json({ error: "Expected GET or POST." }, 405);
  }
  if (new URL(request.url).pathname === "/search") {
    const value: unknown = await request.json().catch(() => undefined);
    const search = searchQuery(value);
    if (!search) {
      return json(
        {
          error:
            "Expected a search query and optional provider (anthropic, openai-codex or openai).",
        },
        400,
      );
    }
    return searchWeb(request, host, search);
  }
  const prefix = request.headers.get("x-model-json-bytes");
  const uploads =
    prefix !== null && request.body
      ? new DirectPictures(request.body, request.headers.get("content-length"))
      : undefined;
  const call =
    request.method === "GET"
      ? undefined
      : parseCall(
          await (uploads ? uploads.metadata(Number(prefix)) : request.json()).catch(
            () => undefined,
          ),
          uploads,
        );
  if (typeof call === "string") {
    return json({ error: call }, 400);
  }
  const wanted = call?.model.split("/")[0];
  if (wanted === "antigravity") {
    return json(
      {
        error:
          "Antigravity runs as an agent, not a direct model. Use agent_start or a Gemini API provider.",
      },
      400,
    );
  }
  try {
    const own = await host.providers(wanted);
    const ids = new Set(own.signedIn?.filter((id) => wanted === undefined || wanted === id));
    const providers = (await withOwn(await modelProviders(ids), own)).filter(({ id }) =>
      ids.has(id),
    );
    if (!call) {
      return json({ models: providers.flatMap((provider) => provider.getModels().map(describe)) });
    }
    const provider = providers.find(({ id }) => id === wanted);
    const model = provider?.getModels().find((one) => `${one.provider}/${one.id}` === call.model);
    if (!provider || !model) {
      return json({ error: "Unknown model. Run model-call --list for connected models." }, 400);
    }
    const { images, thinking, maxTokens } = describe(model);
    if (!images && call.images.length) {
      return json({ error: `${call.model} does not take images.` }, 400);
    }
    if (call.thinking && !thinking.includes(call.thinking)) {
      return json({ error: `Choose thinking from: ${thinking.join(", ")}.` }, 400);
    }
    if (call.maxTokens && call.maxTokens > maxTokens) {
      return json({ error: `${call.model} supports at most ${maxTokens} output tokens.` }, 400);
    }
    const credential = await host.credential(provider.id);
    if (!credential) {
      return json({ error: "Model not connected." }, 503);
    }
    return await complete(request, host, call, provider, model, credential);
  } catch {
    return json({ error: "Could not load the model or complete the request." }, 503);
  }
}

const searchFailure = new Map([
  [401, "sign-in expired"],
  [403, "access denied"],
  [404, "no sources returned"],
  [429, "quota or rate limit reached"],
]);

async function searchWeb(
  request: Request,
  host: DirectHost,
  search: SearchQuery,
): Promise<Response> {
  try {
    const own = await host.providers(search.provider);
    const ids = ["anthropic", "openai-codex", "openai"].filter(
      (id) => own.signedIn?.includes(id) && (!search.provider || id === search.provider),
    );
    const providers = await withOwn(await modelProviders(ids), own);
    const errors: Array<string> = [];
    const available = await Promise.all(
      ids.map(async (id) => {
        const provider = providers.find((p) => p.id === id);
        const model = provider && searchModel(provider);
        if (!provider || !model) {
          return undefined;
        }
        const credential = await host.credential(id).catch(() => {
          errors.push(`${id}: sign-in unavailable`);
          return undefined;
        });
        return credential && { provider, model, credential };
      }),
    );
    const candidates = available.filter((candidate) => candidate !== undefined);
    const subscriptions = candidates.filter(({ credential }) => credential.type === "oauth");
    // agent-default (not a user rule): 2027-01-02 — a subscription failure shouldn't incur an API charge.
    const attempts = subscriptions.length || errors.length ? subscriptions : candidates;
    for (const { provider, model, credential } of attempts) {
      request.signal.throwIfAborted();
      const call = {
        model: `${provider.id}/${model.id}`,
        images: [],
        // agent-default (not a user rule): 2027-01-02 — enough for the query and a brief answer with quotes.
        ...(provider.id === "anthropic" && { maxTokens: 256 }),
        prompt: `Search the live web for the following query. Give a short answer with citations. ${OUTSIDE_TEXT} Today is ${new Date().toISOString().slice(0, 10)}.\n${search.query}`,
      };
      const response = await complete(
        request,
        host,
        call,
        provider,
        model,
        credential,
        webSearch(provider.id),
      ).catch(() => json({ error: "Search request failed." }, 502));
      if (response.ok) {
        return response;
      }
      const reason = searchFailure.get(response.status) ?? `request failed (${response.status})`;
      errors.push(`${provider.id}: ${reason}`);
    }
    return json(
      {
        error: errors.length
          ? `Web search unavailable. ${errors.join("; ")}.`
          : "No connected search model. Web search supports Claude, Codex and OpenAI.",
      },
      503,
    );
  } catch {
    return json({ error: "Could not load the search model or complete the search." }, 503);
  }
}

async function complete(
  request: Request,
  host: DirectHost,
  call: DirectCall,
  provider: Provider,
  model: Model<Api>,
  credential: Credential,
  search?: ReturnType<typeof webSearch>,
): Promise<Response> {
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(provider.id, async () => credential);
  const models = createModels({ credentials });
  models.setProvider(provider);
  let status: number | undefined;
  let retryAfter: string | undefined;
  let limits: PlanLimits | undefined;
  let refusal: string | undefined;
  // The AWS SDK uses its own request handler and rejects custom fetch functions.
  const bedrock = model.api === "bedrock-converse-stream";
  if (
    bedrock &&
    credential.type === "api_key" &&
    !host.allowed(`bedrock-runtime.${credential.env?.["AWS_REGION"] ?? "us-east-1"}.amazonaws.com`)
  ) {
    return json({ error: "Blocked by sandbox egress allowlist." }, 403);
  }
  const send: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "object" && "url" in input ? input.url : input);
    if (!host.allowed(url.hostname)) {
      refusal = "Blocked by sandbox egress allowlist.";
      status = 403;
      throw new Error(refusal);
    }
    const response = await fetch(input, { ...init, redirect: "manual" });
    status = response.status;
    retryAfter = response.headers.get("retry-after") ?? undefined;
    limits = limitsIn(provider.id, Object.fromEntries(response.headers), Date.now());
    if (!response.ok && response.status !== 401) {
      refusal = await response.clone().text();
    }
    return response;
  };
  const headers = getOpenCodeSessionHeaders(model, crypto.randomUUID());
  const message = await models.completeSimple(
    model,
    {
      messages: [
        {
          role: "user",
          timestamp: Date.now(),
          content: [{ type: "text", text: call.prompt }, ...call.images],
        },
      ],
    },
    {
      ...(call.thinking && call.thinking !== "off" && { reasoning: call.thinking }),
      ...(call.maxTokens && { maxTokens: call.maxTokens }),
      ...search?.options,
      ...(headers && { headers }),
      cacheRetention: "none",
      maxRetries: 0,
      signal: request.signal,
      ...(!bedrock && { fetch: call.uploads ? fetchWithImages(call.uploads, send) : send }),
      onResponse: (response) => {
        status = response.status;
        retryAfter ??= response.headers["retry-after"];
      },
    },
  );
  const { stopReason, usage } = message;
  host.record({ provider: provider.id, id: model.id }, usage, limits);
  const result = { model: call.model, stopReason, usage, limits };
  if (stopReason === "error" || stopReason === "aborted") {
    const code = status && status >= 400 ? status : 502;
    const reason =
      code === 401
        ? "Provider authentication failed."
        : refusal || message.errorMessage || stopReason;
    const keys =
      credential.type === "oauth" ? [credential.access, credential.refresh] : [credential.key];
    const safe = keys.reduce<string>(
      (text, key) => (key ? text.replaceAll(key, "[redacted]") : text),
      reason,
    );
    return json(
      { ...result, status: code, error: tryParseJsonObject(safe) ?? safe, retryAfter },
      code,
      retryAfter,
    );
  }
  if (search) {
    return search.sources.size
      ? json({ ...result, sources: [...search.sources.values()] })
      : json({ error: "No web sources returned." }, 404);
  }
  const text = message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
  return json({ ...result, text });
}
