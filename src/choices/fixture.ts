import type { JsonObject } from "@earendil-works/pi-durable";

export const CASES = [
  "failure",
  "covered",
  "preview",
  "grant",
  "invite",
  "which",
  "defer",
  "resume",
] as const;
export type Case = (typeof CASES)[number];
// agent-default (not a user rule): 2026-12-29 — three examples of each decision in the paired comparison.
export const VARIANTS = [0, 1, 2] as const;
export type Variant = (typeof VARIANTS)[number];
export const MODELS = ["openai-codex/gpt-6.3-astra", "anthropic/claude-opus-5-6"] as const;
export type Trial = {
  task: Case;
  variant: Variant;
  before: boolean;
  model: (typeof MODELS)[number];
};

export type Call = { name: string; args: JsonObject };
export type Reply = { text: string; isError?: boolean; note?: string };
export type Trace = {
  calls: Array<Call & { result: Reply }>;
  answer: string;
  commentary: Array<string>;
};
export type Fixture = {
  prompt: string;
  guidance?: string | undefined;
  project?: { repo: string; rules: string };
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  respond: (call: Call) => Reply | undefined;
  state: () => JsonObject;
  problems: (trace: Trace) => Array<string>;
};
