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
  Usage,
} from "@earendil-works/pi-ai";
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

function parseCall(value: unknown): DirectCall | string {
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
    const { data, mimeType } = isJsonObject(image) ? image : {};
    if (
      typeof mimeType !== "string" ||
      !/^image\/(?:jpeg|png|gif|webp)$/.test(mimeType) ||
      typeof data !== "string" ||
      !data ||
      data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ) {
      return "Each image needs a mimeType (image/jpeg, image/png, image/gif or image/webp) and base64 data.";
    }
    pictures.push({ type: "image", data, mimeType });
  }
  return {
    model,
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
  const call =
    request.method === "GET" ? undefined : parseCall(await request.json().catch(() => undefined));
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
      !host.allowed(
        `bedrock-runtime.${credential.env?.["AWS_REGION"] ?? "us-east-1"}.amazonaws.com`,
      )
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
        ...(headers && { headers }),
        cacheRetention: "none",
        maxRetries: 0,
        signal: request.signal,
        ...(!bedrock && { fetch: send }),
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
    const text = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
    return json({ ...result, text });
  } catch {
    return json({ error: "Could not load the model or complete the request." }, 503);
  }
}
