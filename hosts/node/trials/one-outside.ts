/**
 * For the offline build on several servers: its stand-ins for Gmail, Slack and the models keep what they were sent in
 * the memory of the server they run in, and its tests ask any server for it. So one server is the outside world for
 * all: the others send it what they would fetch, and the requests for `/offline/…`.
 */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { plainFetch } from "../calls.ts";

type Any = any;
const HEADERS = "x-host-headers";

/** On the others, once the build has put its stand-ins in place: every fetch goes to `first`. */
export function sendOutsideTo(first: string, key: string): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const answer = await plainFetch(`${first}/__host/outside`, {
      method: "POST",
      headers: { "x-host-key": key, "x-host-url": request.url, "x-host-method": request.method, [HEADERS]: JSON.stringify([...request.headers]) },
      body: request.body === null ? null : await request.arrayBuffer(),
      redirect: "manual",
      signal: request.signal,
    });
    const status = Number(answer.headers.get("x-host-status"));
    return new Response([101, 204, 205, 304].includes(status) ? null : answer.body, { status, headers: JSON.parse(answer.headers.get(HEADERS) ?? "[]") });
  }) as typeof fetch;
}

/** On the first: answers what another server would have fetched. */
export async function answerOutside(incoming: IncomingMessage, body: Buffer): Promise<Response> {
  const method = String(incoming.headers["x-host-method"]);
  const answer = await globalThis.fetch(String(incoming.headers["x-host-url"]), {
    method,
    headers: JSON.parse(String(incoming.headers[HEADERS])),
    body: method === "GET" || method === "HEAD" ? null : body,
    redirect: "manual",
  });
  return new Response(answer.body, { headers: { "x-host-status": String(answer.status), [HEADERS]: JSON.stringify([...answer.headers]) } });
}

/** On the others: a request for the stand-ins' own pages goes to the first as it came. */
export async function askFirst(first: string, incoming: IncomingMessage): Promise<Response> {
  const headers = new Headers();
  for (let at = 0; at < incoming.rawHeaders.length; at += 2) {
    headers.append(incoming.rawHeaders[at] ?? "", incoming.rawHeaders[at + 1] ?? "");
  }
  headers.delete("connection");
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  return await plainFetch(`${first}${incoming.url}`, {
    method: incoming.method ?? "GET",
    headers,
    body: hasBody ? (Readable.toWeb(incoming) as Any) : null,
    redirect: "manual",
    ...(hasBody && { duplex: "half" }),
  } as RequestInit);
}
