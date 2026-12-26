import { lazyStream } from "@earendil-works/pi-ai";
import type { Api, AssistantMessageEvent, Provider } from "@earendil-works/pi-ai";
import { isJsonObject } from "./parse.ts";

type Refusal = { why: string; retryAfter?: number };

/**
 * `provider`, telling a limit that passes from a model the plan lacks. pi-ai puts one text over every 429 of ChatGPT,
 * "You have hit your ChatGPT usage limit", also over a brief throttle, and doesn't count that text as worth another try.
 */
export function providerWithLimitReasons<TApi extends Api>(
  provider: Provider<TApi>,
): Provider<TApi> {
  return {
    ...provider,
    streamSimple: (model, context, options) => {
      let refusal: Refusal | undefined;
      const ask = options?.fetch ?? ((input, init) => fetch(input, init));
      const listening: typeof fetch = async (input, init) => {
        const response = await ask(input, init);
        if (response.status !== 429) {
          return response;
        }
        const body = await response.text();
        refusal = refusalOf(body, Date.now());
        const headers = new Headers(response.headers);
        if (refusal.retryAfter !== undefined) {
          headers.set("retry-after", String(refusal.retryAfter));
        }
        return new Response(body, { status: 429, statusText: response.statusText, headers });
      };
      return lazyStream(model, async () =>
        withReason(
          provider.streamSimple(model, context, { ...options, fetch: listening }),
          () => refusal?.why,
        ),
      );
    },
  };
}

async function* withReason(
  events: AsyncIterable<AssistantMessageEvent>,
  why: () => string | undefined,
): AsyncGenerator<AssistantMessageEvent> {
  for await (const event of events) {
    if (event.type !== "error" || event.reason !== "error") {
      yield event;
      continue;
    }
    const said = event.error.errorMessage ?? "";
    const errorMessage = why() ?? (/usage.limit/i.test(said) ? `Rate limited: ${said}` : said);
    yield { ...event, error: { ...event.error, errorMessage } };
  }
}

/** What ChatGPT's 429 means. "Rate limited" is what `ModelRetries` and pi-durable know a passing limit by. */
export function refusalOf(body: string, now: number): Refusal {
  const error = errorOf(body);
  const kind = String(error["code"] ?? error["type"] ?? "");
  const plan = typeof error["plan_type"] === "string" ? ` (${error["plan_type"]})` : "";
  if (kind === "usage_not_included") {
    return { why: `Your ChatGPT plan${plan} doesn't include this model.` };
  }
  const resetsAt = error["resets_at"];
  const retryAfter =
    typeof resetsAt === "number" ? Math.max(0, Math.ceil(resetsAt - now / 1000)) : undefined;
  if (kind === "usage_limit_reached" || retryAfter !== undefined) {
    const why = `Rate limited: your ChatGPT plan${plan} is used up for now.`;
    return retryAfter === undefined
      ? { why }
      : { why: `${why} It resets in about ${roughly(retryAfter)}.`, retryAfter };
  }
  const said = error["message"];
  return {
    why: `Rate limited: ${typeof said === "string" ? said : "ChatGPT takes no more requests for now."}`,
  };
}

function errorOf(body: string) {
  try {
    const parsed: unknown = JSON.parse(body);
    const error = isJsonObject(parsed) ? parsed["error"] : undefined;
    return isJsonObject(error) ? error : {};
  } catch {
    return {};
  }
}

function roughly(seconds: number): string {
  const [size, unit] =
    seconds < 5400 ? [60, "minute"] : seconds < 129_600 ? [3600, "hour"] : [86_400, "day"];
  const count = Math.max(1, Math.round(seconds / Number(size)));
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
