/** What a sign-in that an agent asked for gave: the card that its owner sees in the conversation. */
import { isJsonObject } from "./parse.ts";
import { isPurpose } from "./keep-secret.ts";
import type { Purpose } from "./keep-secret.ts";

export const SIGN_IN_VIEW_TYPE = "application/vnd.cloud-agents.sign-in+json";

export type SignedIn = {
  connector: string;
  /** Its name, such as Gmail. */
  service: string;
  /** Which of the directory it is, for its logo. */
  serviceId: string;
  purpose: Purpose;
  /** Missing when the service doesn't say. */
  account?: string;
  /** What was allowed, as a person reads it. */
  allows: string;
  /** On the agent's `desktop`, or by the owner from its `card`. */
  where: "desktop" | "card";
  at: number;
};

/** Who asked for a sign-in, and where its page opens. */
export type AskedBy = { agentId: string; where: SignedIn["where"] };

export type SignInStart =
  | { authUrl: string; service: string }
  | { needsApp: { name: string; redirectUri: string; setup: string } }
  | { isConnected: true; service: string }
  | { error: string };

/** How it went, for the agent that asked for it. */
export type SignInNews = SignedIn | { connector: string; service: string; problem: string };

export function parseSignedIn(value: unknown): SignedIn | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { connector, service, serviceId, purpose, account, allows, where, at } = value;
  return typeof connector === "string" &&
    typeof service === "string" &&
    typeof serviceId === "string" &&
    isPurpose(purpose) &&
    typeof allows === "string" &&
    (where === "desktop" || where === "card") &&
    typeof at === "number"
    ? {
        connector,
        service,
        serviceId,
        purpose,
        allows,
        where,
        at,
        ...(typeof account === "string" && { account }),
      }
    : undefined;
}
