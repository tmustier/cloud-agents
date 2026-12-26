import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, ModelThinkingLevel, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { ANTIGRAVITY_SIGN_IN } from "./antigravity/sign-in";
import type { CredentialSummary, ModelOption } from "./protocol";

export const DEFAULT_MODEL = "anthropic/claude-opus-5-5";
export const DEFAULT_THINKING = "medium";

const LEVELS: ReadonlyArray<ModelThinkingLevel> = [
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

export function modelProviders(): Array<Provider> {
  return [
    anthropicProvider(),
    overEvents(openaiCodexProvider()),
    openrouterProvider(),
    opencodeGoProvider(),
  ];
}

/** A provider a person can sign in to, and how (`GET /logins`). */
export type SignIn = {
  provider: string;
  name: string;
  /** The subscription its sign-in uses, when it has one. */
  subscription?: string;
  takesKey: boolean;
};

export type SignInRow = SignIn & { signedIn?: CredentialSummary };

export function signIns(): Array<SignIn> {
  return [
    ...modelProviders().map(({ id, name, auth }) => ({
      provider: id,
      name,
      ...(auth.oauth?.isSubscription === true && { subscription: auth.oauth.name }),
      takesKey: auth.apiKey?.login !== undefined,
    })),
    ANTIGRAVITY_SIGN_IN,
  ];
}

/** The models of the providers in `signedIn`. */
export function modelOptions(signedIn: ReadonlySet<string>): Array<ModelOption> {
  return modelProviders()
    .filter((provider) => signedIn.has(provider.id))
    .flatMap((provider) =>
      provider.getModels().map((model) => ({
        id: `${provider.id}/${model.id}`,
        name: model.name,
        provider: provider.name,
        thinking: getSupportedThinkingLevels(model),
        contextWindow: model.contextWindow,
      })),
    );
}

export function parseThinking(value: unknown): ModelThinkingLevel | undefined {
  return LEVELS.find((level) => level === value);
}
