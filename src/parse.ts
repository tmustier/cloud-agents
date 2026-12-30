import type { Credential } from "@earendil-works/pi-ai";
import type { JsonObject } from "@earendil-works/pi-durable";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

export function isJsonObject(value: unknown): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(isJsonValue);
}

export function parseJsonObject(raw: string): JsonObject {
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonObject(parsed)) {
    throw new Error("Expected a JSON object");
  }
  return parsed;
}

/** A request or notification body, or undefined when it isn't a JSON object. */
export function tryParseJsonObject(text: string): JsonObject | undefined {
  try {
    return parseJsonObject(text);
  } catch {
    return undefined;
  }
}

export function parseCredential(value: unknown): Credential | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  if (value["type"] === "api_key" && typeof value["key"] === "string") {
    const env = Object.entries(isJsonObject(value["env"]) ? value["env"] : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return {
      type: "api_key",
      key: value["key"],
      ...(env.length > 0 && { env: Object.fromEntries(env) }),
    };
  }
  if (
    value["type"] === "oauth" &&
    typeof value["access"] === "string" &&
    typeof value["refresh"] === "string" &&
    typeof value["expires"] === "number"
  ) {
    return {
      ...value,
      type: "oauth",
      access: value["access"],
      refresh: value["refresh"],
      expires: value["expires"],
    };
  }
  return undefined;
}

export function parseStoredCredential(raw: string): Credential {
  const parsed: unknown = JSON.parse(raw);
  const credential = parseCredential(parsed);
  if (credential === undefined) {
    throw new Error("Stored credential has an invalid shape");
  }
  return credential;
}

export function formatError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error);
}
