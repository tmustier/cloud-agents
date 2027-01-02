/** Runs the built server on plain Node: node hosts/node/start.ts <build> <data> <port> */
import "./names.ts";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type Duplex, Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { answerOf, bridge, decoded, isKey, MAX_MESSAGE, sent } from "./calls.ts";
import { ran } from "./disk.ts";
import { place, stored } from "./place.ts";
import { serveWire } from "./wire.ts";
import { assets, bucket, provide } from "./names.ts";
import { ObjectHost, stateless } from "./objects.ts";
import { LocalSocket } from "./sockets.ts";

type Any = any;
const [build = "", data = "", port = "8787"] = process.argv.slice(2);
const config = JSON.parse(readFileSync(join(build, "worker.config.json"), "utf8"));

type Handler = (incoming: IncomingMessage, outgoing: ServerResponse) => void;
let handle: Handler = (_, outgoing) => void outgoing.writeHead(503).end();
let upgrade: (incoming: IncomingMessage, socket: Duplex, first: Buffer) => void = (_, socket) => socket.destroy();
// It listens first, on any free port for 0, so that the others can be told where it is.
const http = createServer({ keepAliveTimeout: 30_000, maxHeaderSize: 2 ** 20 }, (incoming, outgoing) => handle(incoming, outgoing));
http.on("upgrade", (incoming, socket, first) => upgrade(incoming, socket, first));
// agent-default (not a user rule): 2027-01-02 — on this machine alone unless `HOST_LISTEN` names another address, such as `::`.
await new Promise<void>((resolve) => void http.listen(Number(port), process.env["HOST_LISTEN"] ?? "127.0.0.1", resolve));
const listening = (http.address() as AddressInfo).port;
const { objects, blobs, key, leave } = await place(data, process.env, process.env["HOST_ADDRESS"] ?? `http://127.0.0.1:${listening}`);
const env: Record<string, unknown> = {};
for (const [name, binding] of Object.entries<Any>(config.env)) {
  env[name] =
    binding.type === "secret"
      ? (process.env[name] ?? "")
      : binding.type === "r2"
        ? bucket(blobs(name))
        : binding.type === "assets"
          ? assets(join(build, "assets"))
          : (process.env[name] ?? binding.value);
}

const host = new ObjectHost(objects);
const exports: Record<string, unknown> = {};
provide(exports, env);
const server = await import(pathToFileURL(join(build, "bundle/index.js")).href);
// The offline build on several servers: see trials/one-outside.ts.
const outsideAt = process.env["HOST_OUTSIDE"];
const oneOutside = process.env["HOST_ONE_OUTSIDE"] && key !== undefined ? await import("./trials/one-outside.ts") : undefined;
if (oneOutside !== undefined && outsideAt !== undefined && key !== undefined) {
  oneOutside.sendOutsideTo(outsideAt, key);
}
const classes: Record<string, Any> = {};
for (const [name, one] of Object.entries(server)) {
  if (name in config.exports) {
    classes[name] = one;
    exports[name] = host.kind(name);
  } else if (name !== "default") {
    exports[name] = stateless(one as Any, env, () => exports);
  }
}
exports["default"] = stateless(class { ctx: Any; constructor(ctx: Any) { this.ctx = ctx; } fetch(request: Request) { return server.default.fetch(request, env, this.ctx); } }, env, () => exports);
host.start(classes, env, exports);

const answer = async (incoming: IncomingMessage, gone: AbortSignal): Promise<Any> => {
  const headers = new Headers();
  for (let at = 0; at < incoming.rawHeaders.length; at += 2) {
    headers.append(incoming.rawHeaders[at]!, incoming.rawHeaders[at + 1]!);
  }
  const hasBody = incoming.headers["content-length"] !== undefined || incoming.headers["transfer-encoding"] !== undefined;
  const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
    method: incoming.method ?? "GET",
    headers,
    signal: gone,
    redirect: "manual",
    body: hasBody && incoming.method !== "GET" && incoming.method !== "HEAD" ? (Readable.toWeb(incoming) as Any) : null,
  });
  return await server.default.fetch(request, env, {
    exports,
    props: {},
    waitUntil: (work: Promise<unknown>) => void Promise.resolve(work).catch((error) => console.error(error)),
    passThroughOnException: () => {},
  });
};

const bodyOf = async (incoming: IncomingMessage) => {
  const parts: Array<Buffer> = [];
  for await (const part of incoming) {
    parts.push(part);
  }
  return Buffer.concat(parts);
};
const isFromPeer = (incoming: IncomingMessage) => key !== undefined && isKey(String(incoming.headers["x-host-key"]), key);

handle = async (incoming, outgoing) => {
  const gone = new AbortController();
  outgoing.once("close", () => outgoing.writableFinished || gone.abort());
  try {
    if (incoming.url === "/__host/alive" && isFromPeer(incoming)) {
      outgoing.writeHead(204, { "x-host-id": objects.others?.self.id ?? "" }).end();
      return;
    }
    const response: Response =
      incoming.url === "/__host/call" && isFromPeer(incoming)
        ? await answerOf(async () => host.serve(decoded(await bodyOf(incoming))))
        : oneOutside !== undefined && incoming.url === "/__host/outside" && isFromPeer(incoming)
          ? await oneOutside.answerOutside(incoming, await bodyOf(incoming))
          : oneOutside !== undefined && outsideAt !== undefined && incoming.url?.startsWith("/offline/")
            ? await oneOutside.askFirst(outsideAt, incoming)
            : await answer(incoming, gone.signal);
    for (const [name, value] of response.headers) {
      outgoing.appendHeader(name, value);
    }
    outgoing.writeHead(response.status);
    outgoing.flushHeaders();
    if (response.body === null) {
      outgoing.end();
      return;
    }
    const reader = response.body.getReader();
    outgoing.once("close", () => void reader.cancel().catch(() => {}));
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      if (!outgoing.write(part.value)) {
        await new Promise((resolve) => {
          outgoing.once("drain", resolve).once("close", resolve);
        });
      }
    }
    outgoing.end();
  } catch (error) {
    if (!gone.signal.aborted) {
      console.error(incoming.method, incoming.url, error);
    }
    if (!outgoing.headersSent) {
      outgoing.writeHead(500);
    }
    outgoing.destroyed || outgoing.end();
  }
};

const upgrades = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
upgrade = async (incoming, socket, first) => {
  if (incoming.url === "/__host/wire" && isFromPeer(incoming)) {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: host-wire\r\n\r\n");
    serveWire(socket, first, (call) => host.serve(call));
    return;
  }
  try {
    const isPeer = incoming.url === "/__host/socket" && isFromPeer(incoming);
    let joined: Response | undefined;
    const answered: Response = isPeer
      ? await answerOf(async () => {
          const made: Response = await host.serve(decoded(Buffer.from(String(incoming.headers["x-host-call"]), "base64")));
          // A socket is joined to the server that asked; any other answer goes back as one.
          joined = made?.webSocket ? made : undefined;
          return joined === undefined ? made : undefined;
        })
      : await answer(incoming, new AbortController().signal);
    const response = joined ?? answered;
    const near: LocalSocket | null = response.webSocket;
    if (!near) {
      const body = Buffer.from(await response.arrayBuffer());
      const headers = isPeer ? [...response.headers].map(([name, value]) => `${name}: ${value}\r\n`).join("") : "";
      socket.write(`HTTP/1.1 ${response.status} No\r\n${headers}content-length: ${body.length}\r\nconnection: close\r\n\r\n`);
      socket.end(body);
      return;
    }
    const protocol = response.headers.get("sec-websocket-protocol");
    upgrades.options.handleProtocols = () => protocol ?? false;
    upgrades.handleUpgrade(incoming, socket, first, (far) => bridge(near, far));
  } catch (error) {
    console.error(incoming.url, error);
    socket.destroy();
  }
};
if (process.env["HOST_STATS"]) {
  const { getHeapSpaceStatistics } = await import("node:v8");
  const mb = (bytes: number) => Math.round(bytes / 2 ** 20);
  setInterval(() => {
    const { rss, heapUsed, heapTotal, external, arrayBuffers } = process.memoryUsage();
    const spaces = getHeapSpaceStatistics().filter((one) => one.space_size > 2 ** 20).map((one) => `${one.space_name.replace("_space", "")} ${mb(one.space_used_size)}/${mb(one.space_size)}`);
    console.error(`stats live=${host.live} sent=${sent.calls} in ${Math.round(sent.ms)} ms statements=${ran.statements} commits=${ran.commits} rss=${mb(rss)} heap=${mb(heapUsed)}/${mb(heapTotal)} external=${mb(external)} buffers=${mb(arrayBuffers)} ${spaces.join(", ")}${process.env["HOST_HELD"] ? ` ${host.held.join("; ")}` : ""}`);
    process.env["HOST_STORED"] && console.error(`stored ${Object.entries(stored).map(([kind, { count, ms }]) => `${kind}: ${count} in ${Math.round(ms)} ms`).join(", ")}`);
  }, Number(process.env["HOST_STATS"])).unref();
}
const collect: (() => void) | undefined = (globalThis as Any).gc;
if (collect !== undefined) {
  // With --expose-gc: what the objects that went to rest held goes back to the machine once nothing is at work,
  // and not at the next burst of it.
  let most = 0;
  setInterval(() => {
    most = Math.max(most, host.live);
    if (host.live < most && host.isQuiet) {
      most = host.live;
      collect();
    }
  }, 1000).unref();
}
if (process.env["HOST_ENDS_WITH_INPUT"]) {
  process.stdin.resume().once("end", () => process.exit());
}
process.once("SIGTERM", () => void leave().finally(() => process.exit(0)));
process.on("unhandledRejection", (error) => console.error("Nobody handled", error));
console.log(`Listening on ${listening}`);
