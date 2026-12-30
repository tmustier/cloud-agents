import { isJsonObject } from "../src/parse.ts";

export type SecretApproval = { tool: "type_secret" | "keep_secret"; secret: string };

export function pendingSecret(rows: unknown, agentId: string, { tool, secret }: SecretApproval) {
  return Array.isArray(rows)
    ? rows
        .filter(isJsonObject)
        .find(
          (one) =>
            one["agentId"] === agentId &&
            one["tool"] === tool &&
            isJsonObject(one["arguments"]) &&
            one["arguments"][tool === "type_secret" ? "secret" : "name"] === secret,
        )
    : undefined;
}
