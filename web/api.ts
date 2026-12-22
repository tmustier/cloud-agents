import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { AgentChanges } from "../src/changes.ts";
import type { AgentRecord } from "../src/protocol.ts";
import type { TimelineEntry, TimelinePage } from "../src/timeline.ts";

/** Cloudflare Access wants the person to sign in again. */
export class SignedOut extends Error {
  override name = "SignedOut";
  constructor() {
    super("You're signed out.");
  }
}

// agent-default (not a user rule): 2026-12-22
const TIMEOUT_MS = 30_000;

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api${path}`, { redirect: "manual", ...init });
  if (response.type === "opaqueredirect" || response.status === 401) {
    throw new SignedOut();
  }
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const why =
      body !== null && typeof body === "object" && "error" in body ? body.error : undefined;
    throw new Error(typeof why === "string" ? why : `The server answered ${response.status}`);
  }
  return response;
}

/** One Worker serves this page and these answers, so their types are the Worker's own. */
async function answerOf<T>(response: Response): Promise<T> {
  // oxlint-disable-next-line typescript/no-unsafe-return -- The body is what the Worker's typed handler just made.
  return response.json();
}

async function read<T>(path: string): Promise<T> {
  const response = await call(path, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  return answerOf<T>(response);
}

async function write<T>(path: string, body: unknown = {}): Promise<T> {
  const response = await call(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return answerOf<T>(response);
}

/** A call whose answer says nothing more than that it worked. */
const change = async (path: string, body: unknown = {}): Promise<void> => {
  await write<object>(path, body);
};

export const api = {
  agents: async (): Promise<Array<AgentRow>> =>
    (await read<Array<AgentRecord>>("/agents?all=1")).toSorted((a, b) => b.createdAt - a.createdAt),
  stream: async (id: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
    const { body } = await call(`/agents/${id}/stream`, { signal });
    if (body === null) {
      throw new Error("The server sent an empty stream");
    }
    return body;
  },
  earlier: (id: string, through: number) =>
    read<TimelinePage>(`/agents/${id}/entries?through=${through}`),
  entry: (id: string, entry: number) => read<TimelineEntry>(`/agents/${id}/entries/${entry}`),
  changes: (id: string) => read<AgentChanges>(`/agents/${id}/changes`),
  /** `requestId` makes a retry after a lost answer start the same agent. */
  start: (of: { task: string; model: string; requestId: string }) =>
    write<{ id: string }>(
      "/agents",
      of.model === "" ? { task: of.task, requestId: of.requestId } : of,
    ),
  /** `messageId` makes a retry after a lost answer send the same message. */
  send: (id: string, text: string, steer: boolean, messageId: string) =>
    write<{ operationId: string }>(`/agents/${id}/messages`, { text, steer, id: messageId }),
  abort: (id: string) => change(`/agents/${id}/abort`),
  stopTree: (id: string) => change(`/agents/${id}/stop`, { tree: true }),
  archive: (id: string) => change(`/agents/${id}/archive`),
  restore: (id: string) => change(`/agents/${id}/restore`),
};
