import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

/** The argument of a call that waits for its owner's yes which says why, for them and not for the service. */
export const REASON = "reason";

const SAYS =
  "What your owner reads on the card above what this would do, away from this conversation and maybe hours later: what it is for and what their yes sets off, in a sentence or two. The service doesn't get it.";

const propertiesOf = (schema: JsonObject): JsonObject =>
  isJsonObject(schema["properties"]) ? schema["properties"] : {};

/** Whether the service has an argument of that name itself, which then stays its own. */
export const ownsReason = (schema: JsonObject): boolean => REASON in propertiesOf(schema);

/** `schema` with the reason in it, which a call can't leave out. */
// agent-rule (not a user rule): 2026-12-31 — he opened the card of an email hours later and nothing on it said why it was sent; of the ways to say so he picked "Asked with the call".
export function withReason(schema: JsonObject): JsonObject {
  const required = Array.isArray(schema["required"]) ? schema["required"] : [];
  return {
    ...schema,
    type: "object",
    properties: { ...propertiesOf(schema), [REASON]: { type: "string", description: SAYS } },
    required: [...required, REASON],
  };
}

/** The reason of a call, and what of the call is the service's. */
export function reasonIn(args: JsonObject): { reason?: string; rest: JsonObject } {
  const { [REASON]: reason, ...rest } = args;
  return typeof reason === "string" && reason.trim() !== ""
    ? { reason: reason.trim(), rest }
    : { rest };
}

/** The call as its card shows it: with the reason beside what the service gets. */
export const withReasonSaid = (args: JsonObject, reason: string | undefined): JsonObject =>
  reason === undefined ? args : { ...args, [REASON]: reason };
