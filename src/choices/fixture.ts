import type { JsonObject } from "@earendil-works/pi-durable";

export type Case =
  | "failure"
  | "covered"
  | "preview"
  | "grant"
  | "invite"
  | "which"
  | "defer"
  | "resume";
export type Variant = 0 | 1 | 2;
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
