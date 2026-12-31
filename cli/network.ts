import { lookup } from "node:dns/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";
import { once } from "node:events";
import { BlockList, connect, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { NetworkStream } from "../src/network.ts";
import { connectDestination, isTunnelPort } from "../src/runner-protocol.ts";
import type { NetworkRequest, NetworkMessage, NetworkConnect } from "../src/runner-protocol.ts";
import type { IncomingMessage } from "node:http";

const special = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.31.196.0/24",
  "192.52.193.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "192.175.48.0/24",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "168.63.129.16/32",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [ip = "", prefix] = cidr.split("/");
  special.addSubnet(ip, Number(prefix), isIP(ip) === 6 ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function publicAddress(ip: string, interfaces = networkInterfaces()): boolean {
  if (ip.includes("%") || !isIP(ip)) {
    return false;
  }
  const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
  if (family === "ipv6" && !globalV6.check(ip, family)) {
    return false;
  }
  if (special.check(ip, family)) {
    return false;
  }
  const local = new BlockList();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      const kind = entry.family === "IPv6" ? "ipv6" : "ipv4";
      const prefix = entry.cidr?.split("/")[1];
      local.addAddress(entry.address, kind);
      if (prefix !== undefined) {
        local.addSubnet(entry.address, Number(prefix), kind);
      }
    }
  }
  return !local.check(ip, family);
}

function hopByHop(name: string): boolean {
  return /^(?:connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|expect)$/i.test(
    name,
  );
}

export function upstreamHeaders(method: string, host: string, fields: NetworkRequest["headers"]) {
  const headers = Object.fromEntries(
    fields.filter(
      ([name]) =>
        !hopByHop(name) &&
        !/^(host|content-length|cf-.*|x-forwarded-.*|forwarded|x-real-ip)$/i.test(name),
    ),
  );
  headers["host"] = host;
  // Node does not default to chunked uploads for DELETE or OPTIONS.
  if (method !== "GET" && method !== "HEAD") {
    headers["transfer-encoding"] = "chunked";
  }
  return headers;
}

async function publicDestination(host: string): Promise<string | undefined> {
  const addresses = await lookup(host, { all: true, order: "ipv4first" });
  return addresses.every(({ address }) => publicAddress(address))
    ? addresses[0]?.address
    : undefined;
}

// agent-default (not a user rule): 2026-12-26 — bound a stalled upstream socket, not the duration of a transfer.
const IDLE_MS = 90_000;

type ExchangePhase = "opening" | "streaming" | "closed";

type Exchange = {
  readonly stream: NetworkStream;
  readonly abort: AbortController;
  phase: ExchangePhase;
};

export class SharedNetwork {
  readonly #requests = new Map<string, Exchange>();

  control(ws: WebSocket, message: NetworkMessage): void {
    const { id } = message;
    if ((message.type === "request" || message.type === "connect") && !this.#requests.has(id)) {
      const abort = new AbortController();
      const close = () => {
        if (!abort.signal.aborted) {
          this.#close(id);
        }
      };
      const stream = new NetworkStream(ws, id, close);
      const exchange: Exchange = { stream, abort, phase: "opening" };
      this.#requests.set(id, exchange);
      const task =
        message.type === "connect"
          ? this.#connect(message, exchange)
          : this.#fetch(message, exchange);
      void task
        .catch(() => {
          if (!abort.signal.aborted && ws.readyState === WebSocket.OPEN) {
            exchange.phase = "closed";
            stream.send({ type: "failed", id });
          }
        })
        .finally(close);
    } else if (message.type === "cancel") {
      this.#close(id);
    } else if (message.type === "credit") {
      this.#requests.get(id)?.stream.credit();
    }
  }

  data(id: string, bytes: Uint8Array): void {
    try {
      this.#requests.get(id)?.stream.receive(bytes);
    } catch {
      this.#close(id);
    }
  }

  #close(id: string): void {
    const request = this.#requests.get(id);
    this.#requests.delete(id);
    if (request !== undefined) {
      request.phase = "closed";
      request.abort.abort();
      request.stream.close();
    }
  }

  disconnect(): void {
    for (const id of this.#requests.keys()) {
      this.#close(id);
    }
  }

  async #connect(message: NetworkConnect, exchange: Exchange): Promise<void> {
    const { id, authority } = message;
    const { stream, abort } = exchange;
    const { signal } = abort;
    const destination = connectDestination(authority);
    if (!destination || !isTunnelPort(destination.port)) {
      exchange.phase = "closed";
      stream.send({ type: "denied", id });
      return;
    }
    const address = await publicDestination(destination.host.replaceAll(/^\[|\]$/g, ""));
    signal.throwIfAborted();
    if (!address) {
      exchange.phase = "closed";
      stream.send({ type: "denied", id });
      return;
    }
    const socket = connect({ host: address, port: destination.port, signal });
    socket.setTimeout(IDLE_MS, () => socket.destroy(new Error("Upstream idle")));
    socket.once("close", () => stream.stopSending());
    await once(socket, "connect");
    signal.throwIfAborted();
    exchange.phase = "streaming";
    stream.send({ type: "response", id, status: 200, headers: [] });
    void stream.body
      .pipeTo(
        new WritableStream<Uint8Array>({
          async write(chunk: Uint8Array) {
            if (!socket.write(chunk)) {
              await once(socket, "drain", { signal });
            }
          },
          close() {
            socket.end();
          },
        }),
      )
      .catch(() => socket.destroy());
    for await (const chunk of socket) {
      if (!Buffer.isBuffer(chunk)) {
        throw new Error("Unexpected TCP data");
      }
      await stream.write(chunk);
    }
    if (socket.closed) {
      throw new Error("Upstream closed");
    }
    stream.end();
  }

  async #fetch(message: NetworkRequest, exchange: Exchange): Promise<void> {
    const { id, method } = message;
    const { stream, abort } = exchange;
    const { signal } = abort;
    const url = new URL(message.url);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      !/^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/u.test(method)
    ) {
      exchange.phase = "closed";
      stream.send({ type: "denied", id });
      return;
    }
    const host = url.hostname.replaceAll(/^\[|\]$/g, "");
    const address = await publicDestination(host);
    signal.throwIfAborted();
    if (!address) {
      exchange.phase = "closed";
      stream.send({ type: "denied", id });
      return;
    }
    const headers = upstreamHeaders(method, url.host, message.headers);
    const open = url.protocol === "https:" ? https : http;
    const request = open({
      hostname: address,
      servername: isIP(host) ? "" : host,
      port: url.port || undefined,
      method,
      path: url.pathname + url.search,
      headers,
      agent: false,
      signal,
    });
    request.setTimeout(IDLE_MS, () => request.destroy(new Error("Upstream idle")));
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      request.once("response", resolve);
      request.on("error", reject);
      request.once("upgrade", (_response, socket) => {
        socket.destroy();
        reject(new Error("Unexpected upgrade"));
      });
    });
    void stream.body
      .pipeTo(
        new WritableStream<Uint8Array>({
          write: (chunk) =>
            new Promise<void>((resolve, reject) => {
              request.write(chunk, (error) => (error ? reject(error) : resolve()));
            }),
          close: () => {
            request.end();
          },
        }),
      )
      .catch(() => {
        if (exchange.phase === "opening") {
          request.destroy(new Error("Upload interrupted"));
        }
      });
    const result = await response;
    signal.throwIfAborted();
    result.once("close", () => {
      if (!result.complete) {
        stream.stopSending();
      }
    });
    const fields: Array<[string, string]> = [];
    for (let i = 0; i < result.rawHeaders.length; i += 2) {
      const name = result.rawHeaders[i];
      const value = result.rawHeaders[i + 1];
      if (name !== undefined && value !== undefined && !hopByHop(name)) {
        fields.push([name, value]);
      }
    }
    exchange.phase = "streaming";
    stream.send({ type: "response", id, status: result.statusCode ?? 502, headers: fields });
    for await (const chunk of result) {
      if (!Buffer.isBuffer(chunk)) {
        throw new Error("Unexpected upstream body");
      }
      await stream.write(chunk);
    }
    stream.end();
  }
}
