import { isJsonObject } from "../parse.ts";
import { roughly } from "../chatgpt-limits.ts";

/** Why a turn of `agy` failed, as it wrote it down: docs/antigravity/README.md, "How a turn fails". */
export type TurnFailure = {
  message: string;
  cause?: string;
  http?: number;
  status?: string;
  reason?: string;
  model?: string;
  resetsAt?: number;
  verifyAt?: string;
  /** The session can't go on, as Google refuses what it has saved, so the bridge makes a new one. */
  stuck: boolean;
  /** The model had answered in this turn before. */
  reached: boolean;
};

export function turnFailureIn(value: unknown): TurnFailure | undefined {
  if (!isJsonObject(value) || typeof value["message"] !== "string") {
    return undefined;
  }
  const { message, cause, http, status, reason, model, resetsAt, verifyAt } = value;
  return {
    message,
    ...(typeof cause === "string" && { cause }),
    ...(typeof http === "number" && { http }),
    ...(typeof status === "string" && { status }),
    ...(typeof reason === "string" && { reason }),
    ...(typeof model === "string" && { model }),
    ...(typeof resetsAt === "number" && Number.isFinite(resetsAt) && { resetsAt }),
    ...(typeof verifyAt === "string" && { verifyAt }),
    stuck: value["stuck"] === true,
    reached: value["reached"] === true,
  };
}

export type Explained =
  | { kind: "limit"; resetsAt?: number; of: string }
  | { kind: "signed-out" }
  /** Pi asks again after an error whose text says that it passes. */
  | { kind: "passing"; why: string }
  | { kind: "final"; why: string };

const CONNECTION =
  /\b(?:stream reading error|request failed: (?:Post|Get) |stream idle timeout|unexpected EOF|network issue connecting)/;

const withoutPrefix = (message: string): string =>
  message.replace(/^(?:agent executor error: |generating and executing: )+/, "").trim();

// The two limits of a plan, as `agy usage` groups them (1.6.7).
function modelsOf(model: string | undefined): string {
  return model === undefined
    ? "Antigravity limit"
    : model.startsWith("gemini")
      ? "Antigravity limit for Gemini models"
      : "Antigravity limit for Claude and GPT models";
}

function verifyLink(given: string | undefined): string | undefined {
  const url = given === undefined ? null : URL.parse(given);
  return url?.protocol === "https:" && url.hostname === "accounts.google.com"
    ? url.href
    : undefined;
}

export function explained(failure: TurnFailure, model: string | undefined): Explained {
  const { http, status, reason, resetsAt, cause = "", reached } = failure;
  const message = withoutPrefix(failure.message);
  const isUsedUp = reason === "QUOTA_EXHAUSTED" || /\bquota reached\b/i.test(message);
  if (isUsedUp) {
    return {
      kind: "limit",
      of: `your ${modelsOf(failure.model ?? model)} is used up for now.`,
      ...(resetsAt !== undefined && { resetsAt }),
    };
  }
  if (http === 429 || status === "RESOURCE_EXHAUSTED") {
    return { kind: "limit", of: message, ...(resetsAt !== undefined && { resetsAt }) };
  }
  if (reason === "VALIDATION_REQUIRED") {
    const link = verifyLink(failure.verifyAt);
    return {
      kind: "final",
      why: `Google asks you to verify your account before you can go on using Antigravity. ${link === undefined ? "Open Antigravity on your computer to do so" : `Do so at ${link}`}, then send your message again.`,
    };
  }
  if (http === 401 || status === "UNAUTHENTICATED") {
    return { kind: "signed-out" };
  }
  if (http === 503 || status === "UNAVAILABLE") {
    return { kind: "passing", why: `Model overloaded at Google: ${message}` };
  }
  // A 404 before the model answered is a model the plan doesn't have; after, it passes (seen by T3 Code).
  if ((http !== undefined && http >= 500) || (http === 404 && reached)) {
    return { kind: "passing", why: `Server error at Google (${http}): ${message}` };
  }
  if (http === undefined && (CONNECTION.test(cause) || CONNECTION.test(message))) {
    return {
      kind: "passing",
      why: "Connection lost between the Antigravity CLI and Google.",
    };
  }
  return { kind: "final", why: `The Antigravity CLI ended its turn: ${message}` };
}

// `ModelRetries` waits for an error whose message starts with "Rate limited".
export function limitText(of: string, resetsAt: number | undefined, now: number): string {
  const left = resetsAt === undefined ? 0 : Math.ceil((resetsAt - now) / 1000);
  return `Rate limited: ${of}${left <= 0 || /\bresets in\b/i.test(of) ? "" : ` It resets in about ${roughly(left)}.`}`;
}
