import type { Api, Provider } from "@earendil-works/pi-ai";
import { providerWithLimitReasons } from "./chatgpt-limits.ts";
import { azureByKey, bedrockByKey, vertexByKey } from "./cloud-providers.ts";

// The provider's other transport is a WebSocket opened with request headers, which a Worker's `WebSocket` doesn't support.
function overEvents<TApi extends Api>(provider: Provider<TApi>): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, { ...options, transport: "sse" }),
  };
}

// An hour's prompt cache costs 2 times the input price to write rather than 1.25 for 5 minutes, but an agent often
// goes on later than 5 minutes: once a long command ends, or something wakes it.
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

/** One of Pi's providers as this server uses it. */
export function adapted(provider: Provider): Provider {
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
}
