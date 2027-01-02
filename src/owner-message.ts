import type { UserRecord } from "./auth.ts";
import { formatError } from "./parse.ts";
import type { SlackPostResult } from "./slack.ts";

export type Delivery = { kind: "delivered" } | { kind: "unavailable" | "failed"; why: string };

export type Notified = Delivery & { inFull: boolean };

function eitherWay(one: Delivery, other: Delivery): Delivery {
  if (one.kind === "delivered" || other.kind === "delivered") {
    return { kind: "delivered" };
  }
  return {
    kind: one.kind === "failed" || other.kind === "failed" ? "failed" : "unavailable",
    why: `${one.why}; ${other.why}`,
  };
}

export async function tellOwner(ways: {
  notify: () => Promise<Notified>;
  slack: () => Promise<Delivery>;
}): Promise<{ delivery: Delivery; inSlack: boolean }> {
  const { inFull, ...notified } = await ways.notify();
  if (notified.kind === "delivered" && inFull) {
    return { delivery: notified, inSlack: false };
  }
  const inSlack = await ways.slack();
  return { delivery: eitherWay(inSlack, notified), inSlack: inSlack.kind === "delivered" };
}

export function slackPerson(
  user: Pick<UserRecord, "slackUserId" | "disabledAt"> | undefined,
): string | undefined {
  return user?.disabledAt === undefined ? user?.slackUserId || undefined : undefined;
}

export function agentPage(of: {
  domain: string;
  isPrimary: boolean;
  agentId: string;
}): string | undefined {
  return of.domain === "" || !of.isPrimary ? undefined : `https://${of.domain}/a/${of.agentId}`;
}

const PASSING: ReadonlySet<string> = new Set([
  "ratelimited",
  "rate_limited",
  "internal_error",
  "fatal_error",
  "service_unavailable",
  "request_timeout",
]);

export const transientSlackError = (error: string) =>
  PASSING.has(error) || /^HTTP (?:429|5)/.test(error);

// agent-default (not a user rule): 2026-12-26
const REGISTER_TRIES = 3;

export async function deliverToOwner({
  post,
  keep,
  register,
}: {
  post: () => Promise<SlackPostResult | undefined>;
  keep: (sent: SlackPostResult) => void;
  register: (sent: SlackPostResult) => Promise<void>;
}): Promise<Delivery> {
  let sent: SlackPostResult | undefined;
  try {
    sent = await post();
  } catch (error) {
    return { kind: "failed", why: `Slack didn’t respond: ${formatError(error)}` };
  }
  if (sent === undefined) {
    return { kind: "unavailable", why: "Slack is not set up" };
  }
  if (!sent.ok) {
    const error = sent.error ?? "unknown";
    return {
      kind: transientSlackError(error) ? "failed" : "unavailable",
      why: `Slack returned an error: ${error}`,
    };
  }
  keep(sent);
  for (let tries = 1; tries <= REGISTER_TRIES; tries++) {
    try {
      await register(sent);
      break;
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({ event: "slack_thread_not_registered", tries, error: formatError(error) }),
      );
    }
  }
  return { kind: "delivered" };
}
