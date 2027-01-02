import type { UserRecord } from "./auth.ts";
import { formatError } from "./parse.ts";
import type { SlackPostResult } from "./slack.ts";

/** `failed` is worth another try; `unavailable` would fail the same way. */
export type Delivery = { kind: "delivered" } | { kind: "unavailable" | "failed"; why: string };

/** How a notification went. `inFull` when a device still signed in took all of it, rather than only the hint. */
export type Notified = Delivery & { inFull: boolean };

/** How a message sent two ways went: delivered if one took it, and worth another try if one may yet. */
function eitherWay(one: Delivery, other: Delivery): Delivery {
  if (one.kind === "delivered" || other.kind === "delivered") {
    return { kind: "delivered" };
  }
  return {
    kind: one.kind === "failed" || other.kind === "failed" ? "failed" : "unavailable",
    why: `${one.why}; ${other.why}`,
  };
}

/**
 * Tells the owner by notification, and in Slack only when no signed-in device took all of it: both would reach the
 * same person twice. `inSlack` says whether Slack has it.
 */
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

/** Where a user gets private messages; undefined for one who gets none. `slackPostMessage` checks that it is a person. */
export function slackPerson(
  user: Pick<UserRecord, "slackUserId" | "disabledAt"> | undefined,
): string | undefined {
  return user?.disabledAt === undefined ? user?.slackUserId || undefined : undefined;
}

/** Where an agent's owner can open it. The page signs in only the primary owner. */
export function agentPage(of: {
  domain: string;
  isPrimary: boolean;
  agentId: string;
}): string | undefined {
  return of.domain === "" || !of.isPrimary ? undefined : `https://${of.domain}/a/${of.agentId}`;
}

/** Slack's errors that pass by themselves. */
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

/**
 * Sends one message. `keep` stores at once what Slack answered; `register` tells others about its thread, and failing
 * at that does not make the message unsent.
 */
export async function deliverToOwner({
  post,
  keep,
  register,
}: {
  /** Undefined when Slack is not set up. */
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
