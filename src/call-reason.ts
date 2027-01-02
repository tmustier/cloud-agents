import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";

export const REASON = "reason";

const SAYS =
  "What your owner reads on the card above what this would do, away from this conversation and maybe hours later: what it is for and what their yes sets off, in a sentence or two. The service doesn't get it.";

const propertiesOf = (schema: JsonObject): JsonObject =>
  isJsonObject(schema["properties"]) ? schema["properties"] : {};

export const ownsReason = (schema: JsonObject): boolean => REASON in propertiesOf(schema);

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

export function reasonIn(args: JsonObject): { reason?: string; rest: JsonObject } {
  const { [REASON]: reason, ...rest } = args;
  return typeof reason === "string" && reason.trim() !== ""
    ? { reason: reason.trim(), rest }
    : { rest };
}

export const withReasonSaid = (args: JsonObject, reason: string | undefined): JsonObject =>
  reason === undefined ? args : { ...args, [REASON]: reason };
