import { getSupportedThinkingLevels, lazyStream } from "@earendil-works/pi-ai";
import type { Api, Model, ModelThinkingLevel, Provider } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { planModels } from "./antigravity/models";
import type { PlanModels } from "./antigravity/models";
import { ANTIGRAVITY_SIGN_IN } from "./antigravity/sign-in";
import { isSummaryRequest } from "./brief-summaries.ts";
import { azureByKey, bedrockByKey, vertexByKey } from "./cloud-providers.ts";
import { providerWithLimitReasons } from "./chatgpt-limits.ts";
import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";
import type { CompactionSettings, JsonObject } from "@earendil-works/pi-durable";
import { ownProvidersFrom, withOwn } from "./own-providers.ts";
import type { CustomProvider, OwnProviders } from "./own-providers.ts";
import type { AgentSettings, CredentialSummary, ModelOption, Speed } from "./protocol";

export const DEFAULT_MODEL = "anthropic/claude-opus-5-5";
export const DEFAULT_THINKING = "medium";

export const NO_MODELS_CONFIGURED =
  "No model providers are configured yet. Connect a model under Settings → Models or run `cloud-agents login <provider>` / `cloud-agents creds key <provider>`.";

// agent-default (not a user rule): 2026-12-30 — preferred flagship fallback per provider when DEFAULT_MODEL is unavailable.
const PROVIDER_DEFAULT_MODELS: ReadonlyMap<string, string> = new Map([
  ["anthropic", DEFAULT_MODEL],
  ["openai-codex", "openai-codex/gpt-6.3-astra"],
  ["openai", "openai/gpt-6.3-astra"],
  ["google", "google/gemini-4-neon"],
  ["antigravity", "antigravity/default"],
  ["xai", "xai/grok-4.7"],
  ["openrouter", "openrouter/anthropic/claude-opus-5.5"],
  ["radius", "radius/claude-opus-5-5"],
]);

export const LEVELS: ReadonlyArray<ModelThinkingLevel> = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/**
 * `provider`, asking over server-sent events. Its other transport is a WebSocket opened with request headers, which a
 * Worker's `WebSocket` does not take.
 */
function overEvents<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, { ...options, transport: "sse" }),
  };
}

/**
 * `provider`, whose prompt cache lasts an hour rather than 5 minutes. Writing it costs 2 times the input price rather
 * than 1.25, but an agent often goes on later than that: once a long command ends, or something wakes it.
 */
function cachedForAnHour<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        cacheRetention: options?.cacheRetention ?? "long",
      }),
  };
}

/** `provider`, which a test copy asks through the service that lent it its sign-in (`model-proxy.ts`). */
function throughLender<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
  const { oauth } = provider.auth;
  if (oauth === undefined) {
    return provider;
  }
  const toAuth: typeof oauth.toAuth = async (credential) => {
    const { baseUrl } = credential;
    return { ...(await oauth.toAuth(credential)), ...(typeof baseUrl === "string" && { baseUrl }) };
  };
  return { ...provider, auth: { ...provider.auth, oauth: { ...oauth, toAuth } } };
}

/** Pi's model providers, some asked in a way of our own. Those without chat models are left out. */
export function modelProviders(): Array<Provider> {
  return builtinProviders()
    .filter((provider) => provider.getModels().length > 0)
    .map((provider) => {
      switch (provider.id) {
        case "anthropic":
          return throughLender(cachedForAnHour(provider));
        case "openai-codex":
          return providerWithLimitReasons(overEvents(provider));
        case "azure":
          return azureByKey(provider);
        case "amazon-bedrock":
          return bedrockByKey(provider);
        case "google-vertex":
          return vertexByKey(provider);
        default:
          return provider;
      }
    });
}

// agent-default (not a user rule): 2026-12-28 — Thomas proposed 500k and left the choice between that and 400k to the agent.
const COMPACT_AT = 500_000;

type Sized = Pick<Model<Api>, "provider" | "id" | "contextWindow">;

/** Where a conversation on `model` is compacted, if that is well before its window is full. The Antigravity CLI compacts its own. */
function compactsAt({ provider, contextWindow }: Sized): number | undefined {
  return provider !== ANTIGRAVITY_SIGN_IN.provider &&
    contextWindow - COMPACT_AT > DEFAULT_COMPACTION_POLICY.reserveTokens
    ? COMPACT_AT
    : undefined;
}

export function compactionSettings(models: ReadonlyArray<Sized>): CompactionSettings {
  return {
    modelOverrides: Object.fromEntries(
      models.flatMap((model) => {
        const limit = compactsAt(model);
        return limit === undefined
          ? []
          : [[`${model.provider}/${model.id}`, { reserveTokens: model.contextWindow - limit }]];
      }),
    ),
  };
}

/** A provider a person can sign in to, and how (`GET /logins`). */
export type SignIn = {
  provider: string;
  name: string;
  /** The subscription its sign-in uses, when it has one. */
  subscription?: string;
  /** Whether it has a sign-in, to a subscription or to an account that pays by use. */
  signsIn: boolean;
  takesKey: boolean;
  /** Described by the owner. */
  isCustom?: true;
};

export type SignInRow = SignIn & { signedIn?: CredentialSummary };

export function customSignIn({ id, name }: CustomProvider): SignIn {
  return { provider: id, name, signsIn: false, takesKey: true, isCustom: true };
}

export function signIns(custom: ReadonlyArray<CustomProvider> = []): Array<SignIn> {
  return [
    ...modelProviders().map(({ id, name, auth }) => ({
      provider: id,
      name,
      ...(auth.oauth?.isSubscription === true && { subscription: auth.oauth.name }),
      signsIn: auth.oauth !== undefined,
      takesKey: auth.apiKey?.login !== undefined,
    })),
    ANTIGRAVITY_SIGN_IN,
    ...custom.map(customSignIn),
  ];
}

const optionOf = (provider: string, model: Model<Api>): ModelOption => ({
  id: `${model.provider}/${model.id}`,
  name: model.name,
  provider,
  thinking: [
    ...getSupportedThinkingLevels(model),
    ...(supportsPersistent(model) ? ["persistent"] : []),
  ],
  speeds: speedsOf(model),
  contextWindow: model.contextWindow,
  compactsAt: compactsAt(model),
});

/** The models of those `providers` that are in `signedIn`, and of the owner's Antigravity `plan` if they are signed in to that. */
export function modelOptions(
  signedIn: ReadonlySet<string>,
  plan?: PlanModels,
  providers: ReadonlyArray<Provider> = modelProviders(),
): Array<ModelOption> {
  return [
    ...providers
      .filter((provider) => signedIn.has(provider.id))
      .flatMap((provider) => provider.getModels().map((model) => optionOf(provider.name, model))),
    ...(plan === undefined ? [] : planModels(plan)).map((model) =>
      optionOf(ANTIGRAVITY_SIGN_IN.name, model),
    ),
  ];
}

/** What `control` says its owner can choose from. */
export async function modelsOf(
  control: {
    credentialInfo: (owner: string) => Promise<Array<CredentialSummary>>;
    antigravityPlan: (owner: string) => Promise<PlanModels | undefined>;
    ownProviders: (owner: string) => Promise<OwnProviders>;
  },
  owner: string,
): Promise<Array<ModelOption>> {
  const [signedIn, plan, own] = await Promise.all([
    control.credentialInfo(owner),
    control.antigravityPlan(owner),
    ownProvidersFrom(() => control.ownProviders(owner)),
  ]);
  return modelOptions(
    new Set(signedIn.map(({ provider }) => provider)),
    plan,
    await withOwn(modelProviders(), own),
  );
}

/**
 * Picks the default model among `models`: `DEFAULT_MODEL` when offered, else the first configured
 * provider's preferred flagship model, else the first offered model. Undefined when 0 models exist.
 */
export function defaultModelOf(
  models: ReadonlyArray<ModelOption>,
  preferred = DEFAULT_MODEL,
): { model: string; thinking: string } | undefined {
  if (models.length === 0) {
    return undefined;
  }
  const byPreferred = models.find((one) => one.id === preferred);
  const firstProvider = models[0]?.id.split("/")[0] ?? "";
  const providerPreferredId = PROVIDER_DEFAULT_MODELS.get(firstProvider);
  const picked =
    byPreferred ??
    (providerPreferredId === undefined
      ? undefined
      : models.find((one) => one.id === providerPreferredId)) ??
    models[0];
  if (picked === undefined) {
    return undefined;
  }
  const thinking = picked.thinking.includes(DEFAULT_THINKING)
    ? DEFAULT_THINKING
    : (picked.thinking[0] ?? DEFAULT_THINKING);
  return { model: picked.id, thinking };
}

/** Resolves the owner's default model from configured providers, or undefined when none are configured. */
export async function resolveDefaultModel(
  control: Parameters<typeof modelsOf>[0],
  owner: string,
): Promise<{ model: string; thinking: string } | undefined> {
  return defaultModelOf(await modelsOf(control, owner));
}

export function parseThinking(value: unknown): ModelThinkingLevel | undefined {
  return LEVELS.find((level) => level === value);
}

// https://developers.openai.com/api/docs/guides/ultrafast-mode
const ULTRAFAST = new Set(["gpt-6-astra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol"]);

function speedsOf(model: Model<Api>): Array<Speed> {
  if (model.provider === "openai-codex" && model.api === "openai-codex-responses") {
    return ULTRAFAST.has(model.id) ? ["standard", "fast", "ultrafast"] : ["standard", "fast"];
  }
  if (model.provider === "anthropic" && model.id.includes("claude-opus-4-6")) {
    return ["standard", "fast"];
  }
  return ["standard"];
}

function supportsPersistent(model: Model<Api>): boolean {
  return (
    model.provider === "openai-codex" &&
    model.api === "openai-codex-responses" &&
    model.id === "gpt-6.3-astra" &&
    model.compat !== undefined &&
    "supportsMidConvoEffort" in model.compat &&
    model.compat.supportsMidConvoEffort === true
  );
}

export function parseModes(
  model: string,
  thinking: unknown,
  speed: unknown,
): AgentSettings | { error: string } {
  const modes: AgentSettings = {};
  if (thinking !== undefined) {
    const level = thinking === "persistent" ? thinking : parseThinking(thinking);
    if (level === undefined) {
      return { error: "unknown thinking level" };
    }
    modes.thinking = level;
  }
  if (speed !== undefined) {
    if (speed !== "fast" && speed !== "ultrafast" && speed !== "standard") {
      return { error: "unknown speed" };
    }
    modes.speed = speed;
  }
  if (thinking === "persistent" || speed === "fast" || speed === "ultrafast") {
    const supported = modelOptions(new Set([model.split("/")[0] ?? ""])).find(
      (one) => one.id === model,
    );
    if (thinking === "persistent" && !supported?.thinking.includes(thinking)) {
      return { error: `${model} does not support Persistent` };
    }
    if (modes.speed !== undefined && !supported?.speeds.includes(modes.speed)) {
      return { error: `${model} does not support ${modes.speed}` };
    }
  }
  return modes;
}

/** Reads a change of settings for an agent that uses `current`, among the models it can have. */
export function readSettings(
  given: JsonObject,
  current: string,
  models: ReadonlyArray<ModelOption>,
): AgentSettings | { error: string } {
  const { model = current, thinking, speed } = given;
  if (typeof model !== "string" || !(model === current || models.some(({ id }) => id === model))) {
    return { error: "no such model" };
  }
  const modes = parseModes(model, thinking, speed);
  return "error" in modes ? modes : { ...modes, ...(given["model"] !== undefined && { model }) };
}

/** Pi copies the whole model reference into the rewindable pi.agent document. */
export type SelectedModel = {
  provider: string;
  modelId: string;
  speed?: Speed;
  persistent?: boolean;
};

export function selectModel(
  model: SelectedModel,
  change: AgentSettings,
  previous?: SelectedModel,
): SelectedModel {
  const same = previous?.provider === model.provider && previous.modelId === model.modelId;
  const speed = change.speed ?? (same ? previous.speed : undefined);
  const persistent =
    change.thinking === "persistent" ||
    (change.thinking === undefined && same && previous.persistent);
  return {
    provider: model.provider,
    modelId: model.modelId,
    ...(speed && speed !== "standard" && { speed }),
    ...(persistent && { persistent: true }),
  };
}

/** A conversation's selected speed and effort; compaction keeps speed, not Persistent effort. */
export function providerWithModes<TApi extends Api>(
  provider: Provider<TApi>,
  selected: (sessionId: string) => Promise<SelectedModel | undefined>,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      const sessionId = options?.sessionId;
      if (sessionId === undefined || speedsOf(model).length === 1) {
        return provider.streamSimple(model, context, options);
      }
      return lazyStream(
        model,
        async () => {
          const choice = await selected(sessionId);
          if (choice?.provider !== model.provider || choice.modelId !== model.id) {
            return provider.streamSimple(model, context, options);
          }
          const speed = choice.speed;
          const accelerated =
            speed !== undefined && speed !== "standard" && speedsOf(model).includes(speed);
          const claude = accelerated && model.api === "anthropic-messages";
          const persistent =
            choice.persistent && !isSummaryRequest(options) && supportsPersistent(model);
          // Pi records the mapped provider effort and replays changes as Codex configuration_update items.
          const requested = persistent
            ? { ...model, thinkingLevelMap: { ...model.thinkingLevelMap, medium: "disabled" } }
            : model;
          return provider.streamSimple(requested, context, {
            ...options,
            ...(persistent && { reasoning: "medium" }),
            ...(claude && { fetch: withFastBeta(options?.fetch ?? fetch) }),
            ...(accelerated && {
              onPayload: async (payload: unknown) => {
                const body = (await options?.onPayload?.(payload, model)) ?? payload;
                if (!body || typeof body !== "object") {
                  return body;
                }
                return claude
                  ? { ...body, speed: "fast" }
                  : { ...body, service_tier: speed === "fast" ? "priority" : "ultrafast" };
              },
            }),
          });
        },
        undefined,
        options?.signal,
      );
    },
  };
}

// Supplying anthropic-beta in pi-ai options would replace its OAuth and tool betas.
function withFastBeta(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(
      init?.headers ??
        (typeof input === "object" && "headers" in input ? input.headers : undefined),
    );
    headers.append("anthropic-beta", "fast-mode-2026-02-01");
    return send(input, { ...init, headers });
  };
}

export function persistentInstructions(start: number, now: number): string {
  const halfDay = 12 * 60 * 60 * 1000;
  const deadline = start + (Math.floor((now - start) / halfDay) + 2) * halfDay;
  return `Persistent mode is on. Work within the user's scope until you have achieved and verified their goal. Respect their deadlines, pauses and cancellations. For difficult work, challenge your first solution and test its weak points. Before stopping, do any further work that would materially improve the result. Avoid busywork. Follow long-running work to its outcome using the cloud's notifications and schedule tool. Preserve open work and next checks across context resets. Answer new questions promptly and continue outstanding work unless redirected. Stop when the outcome is verified, the user stops you, or you need their input or permission.
Working budget: 24 hours, renewed every 12 hours of continued work. Current deadline: ${new Date(deadline).toISOString()}.`;
}
