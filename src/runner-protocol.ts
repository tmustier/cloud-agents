/**
 * Pure runtime-free protocol types, target parsing, and binary frame encoding for
 * outbound Mac/Rex runners communicating over WebSockets with a Runner Durable Object.
 */
import type { JsonObject } from "@earendil-works/pi-durable";

type Fields = Array<[string, string]>;
export type NetworkRequest = {
  type: "request";
  id: string;
  url: string;
  method: string;
  headers: Fields;
};
export type NetworkConnect = { type: "connect"; id: string; authority: string };
export type NetworkResponse = { type: "response"; id: string; status: number; headers: Fields };
export type NetworkMessage =
  | NetworkRequest
  | NetworkConnect
  | NetworkResponse
  | { type: "credit" | "cancel" | "denied" | "failed"; id: string };

function fields(value: JsonObject[string] | undefined): value is Fields {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        Array.isArray(item) &&
        item.length === 2 &&
        item.every((v: unknown) => typeof v === "string"),
    )
  );
}

function networkMessage(value: JsonObject): NetworkMessage | undefined {
  const { type, id, url, method, headers, status } = value;
  if (!isWireId(id) || !id.startsWith("net:")) {
    return undefined;
  }
  if (type === "cancel" || type === "failed" || type === "credit" || type === "denied") {
    return { type, id };
  }
  if (type === "connect" && typeof value["authority"] === "string") {
    return { type, id, authority: value["authority"] };
  }
  if (!fields(headers)) {
    return undefined;
  }
  if (type === "request" && typeof url === "string" && typeof method === "string") {
    return { type, id, url, method, headers };
  }
  if (
    type === "response" &&
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 200 &&
    status <= 599
  ) {
    return { type, id, status, headers };
  }
  return undefined;
}

export function isTunnelPort(port: number): boolean {
  return port === 443 || port === 80;
}

export function connectDestination(authority: string) {
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):([0-9]{1,5})$/iu.exec(authority);
  if (match === null) {
    return undefined;
  }
  try {
    const url = new URL(`https://${authority}`);
    const port = Number(match[2]);
    if (!port || !url.hostname || url.hostname.replaceAll(".", "") === "") {
      return undefined;
    }
    return { host: url.hostname, port };
  } catch {
    return undefined;
  }
}

export type NetworkRoute = "off" | "on" | `runner:${string}`;

export function forwardingRunners(route: NetworkRoute, available: Array<string>): Array<string> {
  return route === "on" ? available : available.filter((id) => route === `runner:${id}`);
}

export function networkRoute(raw: unknown): NetworkRoute | undefined {
  if (raw === "off" || raw === "on") {
    return raw;
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  try {
    return `runner:${normalizeRunnerId(raw.replace(/^runner:/, ""))}`;
  } catch {
    return undefined;
  }
}

export type AgentTarget =
  | { readonly kind: "sandbox" }
  | { readonly kind: "runner"; readonly runnerId: string };

export type RunnerRecord = {
  id: string;
  owner: string;
  name: string;
  defaultCwd?: string;
  hostname?: string;
  platform?: string;
  capabilities?: Array<string>;
  /** Whether it can run commands: it is connected and its helper has answered. */
  online: boolean;
  /** Why a runner that is connected can't run commands. */
  problem?: string;
  lastSeenAt?: number;
  createdAt: number;
  revokedAt?: number;
};

export type RunnerPresenceUpdate = {
  online: boolean;
  problem?: string;
  hostname?: string;
  platform?: string;
  defaultCwd?: string;
  capabilities?: Array<string>;
};

export type RunnerControlMessage =
  | NetworkMessage
  | {
      readonly type: "hello";
      readonly hostname: string;
      readonly platform: string;
      readonly cwd: string;
      readonly capabilities: Array<string>;
    }
  | {
      readonly type: "open";
      readonly sessionId: string;
      readonly token: string;
      readonly cwd?: string;
    }
  | { readonly type: "opened"; readonly sessionId: string }
  | { readonly type: "log"; readonly sessionId: string; readonly line: string }
  | { readonly type: "close"; readonly sessionId: string; readonly reason?: string }
  | { readonly type: "ping"; readonly ts: number }
  | { readonly type: "pong"; readonly ts: number };

const VALID_RUNNER_ID = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function normalizeRunnerId(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  if (!VALID_RUNNER_ID.test(cleaned)) {
    throw new Error(`Invalid runner id: "${raw}"`);
  }
  return cleaned;
}

export function parseAgentTarget(raw?: string): AgentTarget {
  if (raw === undefined || raw.trim() === "" || raw.trim().toLowerCase() === "sandbox") {
    return { kind: "sandbox" };
  }
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("runner:")) {
    const runnerId = normalizeRunnerId(trimmed.slice("runner:".length));
    return { kind: "runner", runnerId };
  }
  throw new Error(`Invalid agent target "${raw}" (expected "sandbox" or "runner:<id>")`);
}

export function formatAgentTarget(target: AgentTarget): string {
  return target.kind === "sandbox" ? "sandbox" : `runner:${target.runnerId}`;
}

export function runnerDoName(owner: string, runnerId: string): string {
  return `${owner}:${runnerId}`;
}

function encodeId(value: string): Uint8Array | undefined {
  if (!value || value.length > 255 || !value.isWellFormed()) {
    return undefined;
  }
  const bytes = new TextEncoder().encode(value);
  return bytes.length <= 255 ? bytes : undefined;
}

function isWireId(value: JsonObject[string] | undefined): value is string {
  return typeof value === "string" && encodeId(value) !== undefined;
}

/**
 * Encodes a multiplexed binary data frame: `[1 byte sessionId length][UTF-8 sessionId][payload bytes]`.
 */
export function encodeRunnerDataFrame(sessionId: string, payload: Uint8Array): Uint8Array {
  const idBytes = encodeId(sessionId);
  if (idBytes === undefined) {
    throw new Error("Expected 1–255 UTF-8 bytes for a runner session ID");
  }
  const frame = new Uint8Array(1 + idBytes.byteLength + payload.byteLength);
  frame[0] = idBytes.byteLength;
  frame.set(idBytes, 1);
  frame.set(payload, 1 + idBytes.byteLength);
  return frame;
}

export function decodeRunnerDataFrame(
  frame: Uint8Array,
): { sessionId: string; payload: Uint8Array } | undefined {
  if (frame.byteLength < 2) {
    return undefined;
  }
  const idLen = frame[0] ?? 0;
  if (idLen === 0 || frame.byteLength < 1 + idLen) {
    return undefined;
  }
  let sessionId: string;
  try {
    sessionId = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      frame.subarray(1, 1 + idLen),
    );
  } catch {
    return undefined;
  }
  const payload = frame.slice(1 + idLen);
  return { sessionId, payload };
}

export function parseRunnerControlMessage(raw: string): RunnerControlMessage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed) || typeof parsed["type"] !== "string") {
    return undefined;
  }
  switch (parsed["type"]) {
    case "hello": {
      if (
        typeof parsed["hostname"] !== "string" ||
        typeof parsed["platform"] !== "string" ||
        typeof parsed["cwd"] !== "string"
      ) {
        return undefined;
      }
      const capabilities = Array.isArray(parsed["capabilities"])
        ? parsed["capabilities"].filter((c): c is string => typeof c === "string")
        : [];
      return {
        type: "hello",
        hostname: parsed["hostname"],
        platform: parsed["platform"],
        cwd: parsed["cwd"],
        capabilities,
      };
    }
    case "open": {
      if (!isWireId(parsed["sessionId"]) || typeof parsed["token"] !== "string") {
        return undefined;
      }
      const msg: RunnerControlMessage =
        typeof parsed["cwd"] === "string" && parsed["cwd"] !== ""
          ? {
              type: "open",
              sessionId: parsed["sessionId"],
              token: parsed["token"],
              cwd: parsed["cwd"],
            }
          : { type: "open", sessionId: parsed["sessionId"], token: parsed["token"] };
      return msg;
    }
    case "opened":
      return isWireId(parsed["sessionId"])
        ? { type: "opened", sessionId: parsed["sessionId"] }
        : undefined;
    case "log":
      return isWireId(parsed["sessionId"]) && typeof parsed["line"] === "string"
        ? { type: "log", sessionId: parsed["sessionId"], line: parsed["line"] }
        : undefined;
    case "close": {
      if (!isWireId(parsed["sessionId"])) {
        return undefined;
      }
      return typeof parsed["reason"] === "string"
        ? { type: "close", sessionId: parsed["sessionId"], reason: parsed["reason"] }
        : { type: "close", sessionId: parsed["sessionId"] };
    }
    case "ping":
    case "pong":
      return typeof parsed["ts"] === "number" && Number.isFinite(parsed["ts"])
        ? { type: parsed["type"], ts: parsed["ts"] }
        : undefined;
    default:
      return networkMessage(parsed);
  }
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
