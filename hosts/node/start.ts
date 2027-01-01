/** Runs the built server on plain Node: node hosts/node/start.ts <build> <data> <port> */
import "./names.ts";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { diskBlobs, diskObjects } from "./disk.ts";
import { assets, bucket, provide } from "./names.ts";
import { ObjectHost, stateless } from "./objects.ts";
import { LocalSocket } from "./sockets.ts";

type Any = any;
const [build = "", data = "", port = "8787"] = process.argv.slice(2);
const config = JSON.parse(readFileSync(join(build, "worker.config.json"), "utf8"));

const env: Record<string, unknown> = {};
for (const [name, binding] of Object.entries<Any>(config.env)) {
  env[name] =
    binding.type === "secret"
      ? (process.env[name] ?? "")
      : binding.type === "r2"
        ? bucket(diskBlobs(join(data, "blobs", name)))
        : binding.type === "assets"
          ? assets(join(build, "assets"))
          : (process.env[name] ?? binding.value);
}

const host = new ObjectHost(diskObjects(join(data, "objects")));
const exports: Record<string, unknown> = {};
provide(exports, env);
const server = await import(pathToFileURL(join(build, "bundle/index.js")).href);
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

const http = createServer({ keepAliveTimeout: 30_000 }, async (incoming, outgoing) => {
  const gone = new AbortController();
  outgoing.once("close", () => outgoing.writableFinished || gone.abort());
  try {
    const response: Response = await answer(incoming, gone.signal);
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
});

const upgrades = new WebSocketServer({ noServer: true, maxPayload: 64 * 2 ** 20 });
http.on("upgrade", async (incoming, socket, first) => {
  try {
    const response = await answer(incoming, new AbortController().signal);
    const near: LocalSocket | null = response.webSocket;
    if (!near) {
      const body = await response.text();
      socket.end(`HTTP/1.1 ${response.status} No\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
      return;
    }
    const protocol = response.headers.get("sec-websocket-protocol");
    upgrades.options.handleProtocols = () => protocol ?? false;
    upgrades.handleUpgrade(incoming, socket, first, (far) => {
      const sendable = (code: number) => code === 1000 || (code >= 1001 && code <= 1014 && ![1004, 1005, 1006].includes(code)) || (code >= 3000 && code < 5000);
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
    });
  } catch (error) {
    console.error(incoming.url, error);
    socket.destroy();
  }
});
process.on("unhandledRejection", (error) => console.error("Nobody handled", error));
http.listen(Number(port), "127.0.0.1", () => console.log(`Listening on ${port}`));
