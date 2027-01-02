import { isJsonObject } from "./parse.ts";
import { isPurpose } from "./keep-secret.ts";
import type { Purpose } from "./keep-secret.ts";

export const SIGN_IN_VIEW_TYPE = "application/vnd.cloud-agents.sign-in+json";

export type SignedIn = {
  connector: string;
  service: string;
  serviceId: string;
  purpose: Purpose;
  account?: string;
  allows: string;
  where: "desktop" | "card";
  at: number;
};

export type AskedBy = { agentId: string; where: SignedIn["where"] };

export type SignInStart =
  | { authUrl: string; service: string }
  | { needsApp: { name: string; redirectUri: string; setup: string } }
  | { isConnected: true; service: string }
  | { error: string };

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
