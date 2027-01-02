import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "../parse";

export const BRIDGE_PORT = 7431;

// agent-default (not a user rule): 2026-12-26 — how long one request for events waits for the first of them.
const WAIT_MS = 25_000;

type Placed = { seq: number; turn: string };

export type ToolEvent = Placed & {
  type: "tool";
  id: string;
  /** The `seq` of the first event this tool had. */
  first: number;
  title: string;
  kind: string;
  input: JsonObject;
  status: "running" | "done" | "failed";
  output?: string;
};

export type CallEvent = Placed & {
  type: "call";
  id: string;
  name: string;
  arguments: JsonObject;
};

export type UsageEvent = Placed & {
  type: "usage";
  used?: number;
  size?: number;
  usage?: { [field: string]: number };
  /** `usage` is that of one model request. */
  isRequest: boolean;
  /**
   * What it counts besides the stream's requests: the rest of what an `answer` to a prompt counted, what agy's
   * `database` has and the stream did not tell, or a `compaction` between turns.
   */
  about?: string;
};

/** How the requests a turn counted compare with those agy wrote down in its conversation database. */
export type UsageCheck =
  | {
      requests: number;
      agrees: boolean;
      database?: { [field: string]: number };
      stream?: { [field: string]: number };
      streamRequests?: number;
    }
  | { error: string };

/** What happened to the CLI's session as a turn began, when it was more than going on. */
export type SessionEvent = Placed & {
  type: "session";
  /**
   * `resumed` by a new `agy`, made `new` (and told the conversation so far), changes `applied` in place, which makes it
   * read all of it anew, or changes `told` in the prompt.
   */
  session: "resumed" | "new" | "applied" | "told";
  /** Why `agy` was started in this turn. */
  agy?: string;
  why?: string;
  changed?: Array<"instructions" | "tools">;
  /** The part of the instructions where they first changed. */
  where?: string;
  bytes?: number;
};

export type EndEvent = Placed & {
  type: "end";
  stop: "end" | "cancelled" | "refused" | "length" | "error";
  error?: string;
  code?: number;
  /** The bridge was started again while the turn ran. */
  interrupted: boolean;
  usage?: { [field: string]: number };
  checked?: UsageCheck;
  used?: number;
  size?: number;
};

/** One line of the bridge's event log (docs/antigravity/README.md). */
export type BridgeEvent =
  | (Placed & { type: "text" | "thought"; text: string })
  | ToolEvent
  | CallEvent
  | (Placed & { type: "result" })
  | UsageEvent
  | SessionEvent
  | EndEvent;

export type PromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type ResultBlock = PromptBlock;

export type TurnRequest = {
  id: string;
  prompt: Array<PromptBlock>;
  history?: string;
  missed?: string;
  model?: string;
  effort?: string;
  instructions?: string;
  tools: Array<{ name: string; description: string; inputSchema: object }>;
};

export type BridgeOption = {
  id: string;
  current?: string;
  values: Array<{ value: string; name: string }>;
};

/** Where in the events of the bridge started as `epoch` the memory of the CLI's session ends. */
export type Known = { epoch: string; seq: number };

export type BridgeHealth = {
  turn: string | undefined;
  options: Array<BridgeOption>;
  contextWindow?: number;
  /** What the session remembers of the starts before this one; undefined when the bridge can't tell. */
  known?: ReadonlyArray<Known>;
  /** What the bridge's code can be asked; undefined before it said. */
  protocol?: number;
  /** `agy` made a model request recently enough that its cache is likely still there. */
  isWarm?: boolean;
};

/** The bridge did not answer, or not as its contract says. Asking again is safe: its requests change nothing twice. */
export class BridgeUnreachable extends Error {
  override readonly name = "BridgeUnreachable";

  constructor(what: string) {
    // Pi asks a model again after an error that says "connection lost".
    super(`Connection lost to the Antigravity CLI: ${what}`);
  }
}

export const isUnreachable = (error: unknown): error is BridgeUnreachable =>
  error instanceof Error && error.name === "BridgeUnreachable";

/** Sends one request to the bridge; undefined when its machine sleeps or nothing listens there. */
export type SendToBridge = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
) => Promise<Response | undefined>;

const STATUSES = ["running", "done", "failed"] as const;
const STOPS = ["end", "cancelled", "refused", "length", "error"] as const;

const stringIn = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

function usageIn(value: unknown): { [field: string]: number } | undefined {
  return isJsonObject(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([field, count]) =>
          typeof count === "number" ? [[field, count]] : [],
        ),
      )
    : undefined;
}

const SESSIONS = ["resumed", "new", "applied", "told"] as const;
const CHANGES = ["instructions", "tools"] as const;

function checkIn(value: unknown): UsageCheck | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { requests, agrees, error, streamRequests } = value;
  if (typeof error === "string") {
    return { error };
  }
  if (typeof requests !== "number" || typeof agrees !== "boolean") {
    return undefined;
  }
  const database = usageIn(value["database"]);
  const stream = usageIn(value["stream"]);
  return {
    requests,
    agrees,
    ...(database !== undefined && { database }),
    ...(stream !== undefined && { stream }),
    ...(typeof streamRequests === "number" && { streamRequests }),
  };
}

export function parseEvent(value: unknown): BridgeEvent | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { seq, turn, type, id } = value;
  if (typeof seq !== "number" || typeof turn !== "string") {
    return undefined;
  }
  const placed = { seq, turn };
  switch (type) {
    case "text":
    case "thought":
      return { ...placed, type, text: stringIn(value["text"]) ?? "" };
    case "result":
      return { ...placed, type };
    case "tool": {
      const status = STATUSES.find((one) => one === value["status"]);
      const { first, title, kind, input } = value;
      if (status === undefined || typeof first !== "number" || typeof id !== "string") {
        return undefined;
      }
      const output = stringIn(value["output"]);
      return {
        ...placed,
        type,
        id,
        first,
        title: stringIn(title) ?? "",
        kind: stringIn(kind) ?? "other",
        input: isJsonObject(input) ? input : {},
        status,
        ...(output !== undefined && { output }),
      };
    }
    case "call": {
      const { name, arguments: given } = value;
      return typeof id === "string" && typeof name === "string"
        ? { ...placed, type, id, name, arguments: isJsonObject(given) ? given : {} }
        : undefined;
    }
    case "usage": {
      const usage = usageIn(value["usage"]);
      const used = typeof value["used"] === "number" ? value["used"] : undefined;
      const size = typeof value["size"] === "number" ? value["size"] : undefined;
      return {
        ...placed,
        type,
        ...(used !== undefined && { used }),
        ...(size !== undefined && { size }),
        ...(usage !== undefined && { usage }),
        isRequest: value["request"] === true,
        ...(typeof value["about"] === "string" && { about: value["about"] }),
      };
    }
    case "session": {
      const session = SESSIONS.find((one) => one === value["session"]);
      if (session === undefined) {
        return undefined;
      }
      const { changed, bytes } = value;
      const agy = stringIn(value["agy"]);
      const why = stringIn(value["why"]);
      const where = stringIn(value["where"]);
      return {
        ...placed,
        type,
        session,
        ...(agy !== undefined && { agy }),
        ...(why !== undefined && { why }),
        ...(Array.isArray(changed) && {
          changed: CHANGES.filter((one) => changed.includes(one)),
        }),
        ...(where !== undefined && { where }),
        ...(typeof bytes === "number" && { bytes }),
      };
    }
    case "end": {
      const stop = STOPS.find((one) => one === value["stop"]);
      if (stop === undefined) {
        return undefined;
      }
      const usage = usageIn(value["usage"]);
      const checked = checkIn(value["checked"]);
      const error = stringIn(value["error"]);
      const used = typeof value["used"] === "number" ? value["used"] : undefined;
      const size = typeof value["size"] === "number" ? value["size"] : undefined;
      return {
        ...placed,
        type,
        stop,
        interrupted: value["interrupted"] === true,
        ...(error !== undefined && { error }),
        ...(typeof value["code"] === "number" && { code: value["code"] }),
        ...(usage !== undefined && { usage }),
        ...(checked !== undefined && { checked }),
        ...(used !== undefined && { used }),
        ...(size !== undefined && { size }),
      };
    }
    default:
      return undefined;
  }
}

function parseKnown(value: unknown): Array<Known> {
  return isJsonObject(value) &&
    typeof value["epoch"] === "string" &&
    typeof value["seq"] === "number"
    ? [{ epoch: value["epoch"], seq: value["seq"] }]
    : [];
}

function parseOptions(value: unknown): Array<BridgeOption> {
  return (Array.isArray(value) ? value : []).flatMap((option: unknown): Array<BridgeOption> => {
    if (!isJsonObject(option) || typeof option["id"] !== "string") {
      return [];
    }
    const { id, values } = option;
    const current = stringIn(option["current"]);
    return [
      {
        id,
        ...(current !== undefined && { current }),
        values: (Array.isArray(values) ? values : []).flatMap((entry: unknown) => {
          const chosen = isJsonObject(entry) ? stringIn(entry["value"]) : undefined;
          return chosen === undefined || !isJsonObject(entry)
            ? []
            : [{ value: chosen, name: stringIn(entry["name"]) ?? chosen }];
        }),
      },
    ];
  });
}

/** The bridge as one start of it left it running, named by `epoch`: a later one may have lost the end of its log. */
export class Bridge {
  readonly epoch: string;
  readonly #send: SendToBridge;

  constructor(epoch: string, send: SendToBridge) {
    this.epoch = epoch;
    this.#send = send;
  }

  async #ask(
    method: "GET" | "POST",
    path: string,
    { body, signal, unknown }: { body?: object; signal?: AbortSignal; unknown?: JsonObject } = {},
  ): Promise<JsonObject> {
    const response = await this.#send(path, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(signal !== undefined && { signal }),
    });
    signal?.throwIfAborted();
    if (response === undefined) {
      throw new BridgeUnreachable("its machine did not answer");
    }
    const answer: unknown = await response.json().catch(() => undefined);
    if (response.status === 404 && unknown !== undefined) {
      return unknown;
    }
    if (!response.ok || !isJsonObject(answer)) {
      const said = isJsonObject(answer) ? stringIn(answer["error"]) : undefined;
      const asked = `${method} ${path.split("?")[0]}`;
      throw new BridgeUnreachable(`${asked} answered ${response.status} ${said ?? ""}`.trim());
    }
    return answer;
  }

  async health(): Promise<BridgeHealth> {
    const { turn, options, contextWindow, known, protocol, isWarm } = await this.#ask(
      "GET",
      "/health",
    );
    return {
      turn: stringIn(turn),
      options: parseOptions(options),
      ...(typeof contextWindow === "number" && contextWindow > 0 && { contextWindow }),
      ...(Array.isArray(known) && { known: known.flatMap(parseKnown) }),
      ...(typeof protocol === "number" && { protocol }),
      ...(typeof isWarm === "boolean" && { isWarm }),
    };
  }

  /** The events after `after`, waiting for the first of them; none when there was none in that time. */
  async events(after: number, signal?: AbortSignal, wait = WAIT_MS): Promise<Array<BridgeEvent>> {
    const { events } = await this.#ask("GET", `/events?after=${after}&wait=${wait}`, {
      ...(signal !== undefined && { signal }),
    });
    return (Array.isArray(events) ? events : []).flatMap(
      (event: unknown) => parseEvent(event) ?? [],
    );
  }

  /** Starts a turn, or steers the one that runs. Its events are those after `from`; a known `id` changes nothing. */
  async postTurn(
    request: TurnRequest,
    signal?: AbortSignal,
  ): Promise<{ turn: string; from: number }> {
    const { turn, from } = await this.#ask("POST", "/turns", {
      body: request,
      ...(signal !== undefined && { signal }),
    });
    if (typeof turn !== "string" || typeof from !== "number") {
      throw new BridgeUnreachable("POST /turns answered without a turn");
    }
    return { turn, from };
  }

  /** Answers a `call`. False when nobody waits for it any more, as its turn is over, and it was not answered before. */
  async postResult(
    id: string,
    text: string,
    isError: boolean,
    content?: ReadonlyArray<ResultBlock>,
  ): Promise<boolean> {
    const { delivered } = await this.#ask("POST", "/results", {
      body: { id, text, isError, ...(content !== undefined && { content }) },
      unknown: { delivered: false },
    });
    return delivered === true;
  }

  /** Asks `agy` to compact its live session context. */
  async compact(
    signal?: AbortSignal,
  ): Promise<{ compacted: boolean; used?: number; size?: number }> {
    const { compacted, used, size } = await this.#ask("POST", "/compact", {
      ...(signal !== undefined && { signal }),
    });
    return {
      compacted: compacted === true,
      ...(typeof used === "number" && { used }),
      ...(typeof size === "number" && { size }),
    };
  }

  async cancel(): Promise<void> {
    await this.#ask("POST", "/cancel");
  }
}
