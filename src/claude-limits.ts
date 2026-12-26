import type { Api, Provider } from "@earendil-works/pi-ai";

export type LimitWindow = {
  hours: number;
  /** How much of it is used, 0 to 1. */
  used: number;
  resetsAt: number;
};

/** `GET /limits`: how much of the Claude subscription was used when a model last answered. */
export type ClaudeLimits = { at: number; windows: Array<LimitWindow> };

const WINDOWS = [
  { name: "5h", hours: 5 },
  { name: "7d", hours: 7 * 24 },
];

/**
 * Anthropic's answers to a subscription's sign-in carry these headers, which it does not document: one set for each
 * window the subscription has. An API key's have none. Utilization is a share from 0 to 1, and a reset is in seconds since 1970.
 */
export function claudeLimits(
  headers: { [name: string]: string },
  now: number,
): ClaudeLimits | undefined {
  const windows = WINDOWS.flatMap(({ name, hours }) => {
    const used = Number.parseFloat(
      headers[`anthropic-ratelimit-unified-${name}-utilization`] ?? "",
    );
    const reset = Number.parseFloat(headers[`anthropic-ratelimit-unified-${name}-reset`] ?? "");
    return Number.isFinite(used) && Number.isFinite(reset)
      ? [{ hours, used, resetsAt: reset * 1000 }]
      : [];
  });
  return windows.length === 0 ? undefined : { at: now, windows };
}

/** `limits` without the windows that have ended since, of which only the next answer can tell. */
export function limitsLeft(
  limits: ClaudeLimits | undefined,
  now: number,
): ClaudeLimits | undefined {
  const windows = limits?.windows.filter(({ resetsAt }) => resetsAt > now) ?? [];
  return limits === undefined || windows.length === 0 ? undefined : { at: limits.at, windows };
}

/** `provider`, telling what its answers say of the limits. */
export function providerWithLimits<TApi extends Api>(
  provider: Provider<TApi>,
  tell: (limits: ClaudeLimits) => void,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) =>
      provider.streamSimple(model, context, {
        ...options,
        onResponse: async (response, of) => {
          const limits = claudeLimits(response.headers, Date.now());
          if (limits !== undefined) {
            tell(limits);
          }
          await options?.onResponse?.(response, of);
        },
      }),
  };
}
