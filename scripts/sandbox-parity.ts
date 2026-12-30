import { readFileSync } from "node:fs";
import { isJsonObject } from "../src/parse.ts";

export const providers = ["cloudflare", "e2b", "sailbox"] as const;
type Provider = (typeof providers)[number];
type Api = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; json: unknown }>;

export async function parityProbe(api: Api, sandboxProvider: Provider, model: string) {
  const request = async (method: string, path: string, body?: unknown) => {
    const { status, json } = await api(method, path, body);
    if (status < 200 || status >= 300) {
      throw new Error(`${method} ${path}: ${status} ${JSON.stringify(json)}`);
    }
    return json;
  };
  const file = await request(
    "POST",
    "/files?name=sandbox-parity.sh",
    readFileSync(`${import.meta.dirname}/sandbox-parity.sh`),
  );
  if (!isJsonObject(file) || typeof file["id"] !== "string") {
    throw new Error("Missing probe file ID");
  }
  try {
    const started = await request("POST", "/agents", {
      name: `Parity: ${sandboxProvider}`,
      sandboxProvider,
      model,
      thinking: "off",
      files: [file["id"]],
      task: `Use read_file_ref with fileId ${file["id"]} and saveTo /tmp/sandbox-parity.sh. Run exactly \`bash /tmp/sandbox-parity.sh\` with bash. Reply with the output, including any errors.`,
    });
    if (
      !isJsonObject(started) ||
      typeof started["id"] !== "string" ||
      typeof started["operationId"] !== "string"
    ) {
      throw new Error("Missing probe agent or operation ID");
    }
    const path = `/agents/${started["id"]}`;
    try {
      for (;;) {
        const wait = await request(
          "GET",
          `${path}/wait/${encodeURIComponent(started["operationId"])}`,
        );
        if (isJsonObject(wait) && wait["status"] === "running") {
          continue;
        }
        if (!isJsonObject(wait) || wait["status"] !== "done") {
          throw new Error(`${path}: ${JSON.stringify(wait)}`);
        }
        break;
      }
      const agent = await request("GET", path);
      if (!isJsonObject(agent) || agent["sandboxProvider"] !== sandboxProvider) {
        throw new Error(`Agent ${path} did not run on ${sandboxProvider}`);
      }
      const transcript = await request("GET", `${path}/transcript`);
      return parityResult(transcript);
    } finally {
      await request("POST", `${path}/stop`);
    }
  } finally {
    await request("DELETE", `/files/${file["id"]}`);
  }
}

export function parityResult(transcript: unknown) {
  if (!Array.isArray(transcript)) {
    throw new Error("Missing parity transcript");
  }
  const lines = transcript.filter(isJsonObject);
  for (const [index, line] of lines.entries()) {
    const text = line["text"];
    if (line["role"] !== "tool call" || typeof text !== "string" || !text.startsWith("bash ")) {
      continue;
    }
    const args: unknown = JSON.parse(text.slice(5));
    const result = lines[index + 1];
    if (
      isJsonObject(args) &&
      args["command"] === "bash /tmp/sandbox-parity.sh" &&
      result?.["role"] === "tool result" &&
      typeof result["text"] === "string" &&
      result["text"].trimEnd().endsWith("sandbox parity passed")
    ) {
      return result["text"];
    }
  }
  throw new Error(`Parity probe did not pass: ${JSON.stringify(lines)}`);
}

if (import.meta.main) {
  const { CLOUD_AGENTS_URL: url, CLOUD_AGENTS_TOKEN: token } = process.env;
  if (!url || !token) {
    throw new Error(
      "Set CLOUD_AGENTS_URL and CLOUD_AGENTS_TOKEN to check all three deployed providers",
    );
  }
  // agent-default (not a user rule): 2026-12-30 — same deadline and model as the deployed agent tests.
  const signal = AbortSignal.timeout(300_000);
  const api: Api = async (method, path, body) => {
    const file = Buffer.isBuffer(body);
    const response = await fetch(`${url.replace(/\/$/, "")}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": file ? "application/octet-stream" : "application/json",
      },
      body: file ? new Uint8Array(body) : JSON.stringify(body),
      signal: path.endsWith("/stop") || method === "DELETE" ? undefined : signal,
    });
    return { status: response.status, json: await response.json() };
  };
  const results = await Promise.allSettled(
    providers.map(async (provider) => {
      const result = await parityProbe(api, provider, "anthropic/claude-haiku-5-5");
      process.stdout.write(`${provider}: ${result.trim()}\n`);
    }),
  );
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      process.stderr.write(`${providers[index]}: ${String(result.reason)}\n`);
      process.exitCode = 1;
    }
  }
}
