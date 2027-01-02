import { createHash, timingSafeEqual } from "node:crypto";
import { deserialize, serialize } from "node:v8";
import { WebSocket, type WebSocket as Far } from "ws";
import type { Peer } from "./logged.ts";
import { LocalSocket } from "./sockets.ts";

type Any = any;

/** A call to an object from another server. */
export type Call = { kind: string; id: string; name?: string; method: string; args: Array<Any> };

/** The server asked doesn't have the object, or can't be reached. */
export class NotThere extends Error {
  readonly isUnreachable: boolean;
  /** Who has it instead, if the server asked knows. */
  readonly holder: Peer | undefined;
  constructor(isUnreachable: boolean, holder?: Peer) {
    super(isUnreachable ? "The server of the object can't be reached" : "The object is not on that server");
    this.isUnreachable = isUnreachable;
    this.holder = holder;
  }
}

/** The fetch of this process, which the application may replace after it loaded. */
export const plainFetch = globalThis.fetch;
const RESULT = "x-host-result";
const KEY = "x-host-key";

/** What only the servers of one setup know, as they all have its store. */
export const keyOf = (...secrets: Array<string>) => createHash("sha256").update(secrets.join("\0")).digest("hex");
export const isKey = (given: string | undefined, key: string) =>
  given !== undefined && given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));

const toWire = async (value: Any): Promise<Any> =>
  value instanceof Request
    ? {
        "\0": "Request",
        url: value.url,
        method: value.method,
        headers: [...value.headers],
        body: value.body === null ? null : new Uint8Array(await value.arrayBuffer()),
      }
    : value;
const fromWire = (value: Any): Any =>
  value?.["\0"] === "Request"
    ? new Request(value.url, { method: value.method, headers: value.headers, body: value.body, redirect: "manual" })
    : value;
export const errorToWire = (error: Any) =>
  error instanceof Error
    ? { ...error, name: error.name, message: error.message, stack: error.stack }
    : { message: String(error), name: "Error" };
export const errorFromWire = (of: Any) => Object.assign(new Error(of.message), of);
/** Nobody listens there, or the name is no more. A connection that takes too long proves nothing of the kind. */
export const isRefused = (error: Any) => ["ECONNREFUSED", "ENOTFOUND"].includes(error?.cause?.code ?? error?.code);
export const lostOnTheWay = (why: unknown) =>
  Object.assign(new Error("The object's server ended during the call", { cause: why }), { retryable: true });

export const encoded = async (call: Call) => serialize({ ...call, args: await Promise.all(call.args.map(toWire)) });
export const decoded = (bytes: Uint8Array): Call => {
  const call: Call = deserialize(bytes);
  return { ...call, args: call.args.map(fromWire) };
};

/**
 * What `peer` says when asked directly, without the store in between: `there`, or `gone` for certain (nobody listens
 * at its address, or a server that came after it does). No answer is neither: a busy server and one that is still
 * starting give none.
 */
export const ask = (peer: Peer, key: string, signal: AbortSignal): Promise<"there" | "gone" | "no answer"> =>
  plainFetch(`${peer.address}/__host/alive`, { headers: { [KEY]: key }, signal }).then(
    (answer) => (answer.status !== 204 ? "no answer" : answer.headers.get("x-host-id") === peer.id ? "there" : "gone"),
    (error) => (isRefused(error) ? "gone" : "no answer"),
  );

/** How many calls went to other servers, and how long they took together. */
export const sent = { calls: 0, ms: 0 };

/** Makes `call` on `peer`. */
export async function callAt(peer: Peer, key: string, call: Call): Promise<Any> {
  const from = performance.now();
  try {
    return await callTo(peer, key, call);
  } finally {
    sent.calls++;
    sent.ms += performance.now() - from;
  }
}

const wires = new Map<string, { call(call: Call): Promise<Any>; end(): void }>();

/** Ends the calls that wait for `peer`, which fell silent. The next call to it opens a new connection. */
export const hangUp = (peer: Peer): void => {
  wires.get(peer.id)?.end();
  wires.delete(peer.id);
};

async function callTo(peer: Peer, key: string, call: Call): Promise<Any> {
  const [first] = call.args;
  if (call.method === "fetch" && first instanceof Request && first.headers.get("upgrade")?.toLowerCase() === "websocket") {
    return await socketAt(peer, key, await encoded(call), first.headers.get("sec-websocket-protocol"));
  }
  let wire = wires.get(peer.id);
  if (wire === undefined) {
    const { wireTo } = await import("./wire.ts");
    wire = wires.get(peer.id) ?? wireTo(peer, key);
    wires.set(peer.id, wire);
  }
  return await wire.call(call);
}

async function answered(kind: string | null, headers: Headers, body: ReadableStream<Uint8Array> | null, whole: () => Promise<Buffer>) {
  switch (kind) {
    case "data":
      return deserialize(await whole());
    case "stream":
      return body ?? new Blob([]).stream();
    case "response": {
      const status = Number(headers.get("x-host-status"));
      return new Response([101, 204, 205, 304].includes(status) ? null : body, { status, headers: JSON.parse(headers.get("x-host-headers") ?? "[]") });
    }
    case "not-there":
      throw new NotThere(false, JSON.parse(headers.get("x-host-holder") ?? "null") ?? undefined);
    case "error":
      throw errorFromWire(deserialize(await whole()));
    default:
      throw lostOnTheWay(new Error(`The server answered ${kind}`));
  }
}

/** What a call made, as the answer to the server that asked. */
export async function answerOf(work: () => Promise<Any>): Promise<Response> {
  try {
    const made = await work();
    if (made instanceof Response) {
      return new Response(made.body, { headers: { [RESULT]: "response", "x-host-status": String(made.status), "x-host-headers": JSON.stringify([...made.headers]) } });
    }
    return made instanceof ReadableStream
      ? new Response(made, { headers: { [RESULT]: "stream" } })
      : new Response(serialize(made), { headers: { [RESULT]: "data" } });
  } catch (error) {
    return error instanceof NotThere
      ? new Response(null, { status: 421, headers: { [RESULT]: "not-there", "x-host-holder": JSON.stringify(error.holder ?? null) } })
      : new Response(serialize(errorToWire(error)), { status: 500, headers: { [RESULT]: "error" } });
  }
}

function socketAt(peer: Peer, key: string, body: Uint8Array, protocols: string | null): Promise<Response> {
  const { promise, resolve, reject } = Promise.withResolvers<Response>();
  const far = new WebSocket(`${peer.address.replace(/^http/, "ws")}/__host/socket`, protocols?.split(/,\s*/) ?? [], {
    headers: { [KEY]: key, "x-host-call": Buffer.from(body).toString("base64") },
    maxPayload: MAX_MESSAGE,
  });
  far.once("open", () => {
    const [near, ours] = LocalSocket.pair();
    bridge(ours, far);
    resolve(new Response(null, { status: 101, webSocket: near, headers: far.protocol ? { "sec-websocket-protocol": far.protocol } : {} } as Any));
  });
  far.once("unexpected-response", (_, answer) => {
    const parts: Array<Buffer> = [];
    const headers = new Headers(Object.entries(answer.headers).flatMap(([name, one]) => (typeof one === "string" ? [[name, one] as [string, string]] : [])));
    answer.on("data", (part) => parts.push(part));
    answer.on("end", () => {
      const whole = Buffer.concat(parts);
      answered(headers.get(RESULT), headers, new Blob([whole]).stream(), async () => whole).then(resolve, reject);
    });
    answer.on("error", (error) => reject(lostOnTheWay(error)));
  });
  far.once("error", (error) => reject(isRefused(error) ? new NotThere(true) : lostOnTheWay(error)));
  return promise;
}

export const MAX_MESSAGE = 64 * 2 ** 20;

/** Joins an end of a socket in this process to one over the network. */
export function bridge(near: LocalSocket, far: Far): void {
  const sendable = (code: number) =>
    code === 1000 || (code >= 1001 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code < 5000);
  near.receiveWith({
    message: (data) => far.send(data),
    close: (code, reason) => (sendable(code) ? far.close(code, reason) : far.close()),
    error: () => far.terminate(),
  });
  far.on("message", (data: Buffer, isBinary) => {
    if (near.readyState === 1) {
      near.send(isBinary ? data : data.toString());
    }
  });
  far.on("close", (code, reason) => (code === 1006 ? near.lose() : near.close(code, reason.toString())));
  far.on("error", () => near.lose());
}
