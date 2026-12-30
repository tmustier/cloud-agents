import { EventEmitter } from "node:events";
import type Net from "node:net";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vite-plus/test";
import { SharedNetwork, publicAddress } from "../cli/network.ts";
import { WINDOW } from "../src/network.ts";
import { decodeRunnerDataFrame, parseRunnerControlMessage } from "../src/runner-protocol.ts";
import { fc } from "./property.ts";

const lookups: Array<PromiseWithResolvers<Array<{ address: string }>>> = [];
vi.mock("node:dns/promises", () => ({
  lookup() {
    const query = Promise.withResolvers<Array<{ address: string }>>();
    lookups.push(query);
    return query.promise;
  },
}));
vi.mock("node:os", () => ({ networkInterfaces: () => ({}) }));

class Peer extends EventEmitter {
  address: string;
  headers: Record<string, string>;
  closed = false;
  complete = false;
  chunks: Array<Buffer> = [];
  constructor(address: string, headers: Record<string, string> = {}) {
    super();
    this.address = address;
    this.headers = headers;
    peers.push(this);
  }
  setTimeout() {}
  end() {}
  destroy() {
    this.closed = true;
    this.emit("close");
  }
  async *[Symbol.asyncIterator]() {
    yield* this.chunks;
  }
}
const peers: Array<Peer> = [];
vi.mock("node:net", async (original) => ({
  ...(await original<typeof Net>()),
  connect: ({ host }: { host: string }) => new Peer(host),
}));
vi.mock("node:https", () => ({
  request: ({ hostname, headers }: { hostname: string; headers: Record<string, string> }) =>
    new Peer(hostname, headers),
}));

function setup() {
  lookups.length = peers.length = 0;
  const sent: Array<unknown> = [];
  function send(data: string | Uint8Array) {
    sent.push(
      typeof data === "string" ? parseRunnerControlMessage(data) : decodeRunnerDataFrame(data),
    );
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the runner writes to this socket; the test delivers messages directly.
  const ws = { send, readyState: WebSocket.OPEN } as WebSocket;
  const runner = new SharedNetwork();
  const id = "net:test";
  function start(tunnel: boolean, method = "GET", headers: Array<[string, string]> = []) {
    runner.control(
      ws,
      tunnel
        ? { type: "connect", id, authority: "upstream.test:443" }
        : { type: "request", id, method, headers, url: "https://upstream.test/path" },
    );
  }
  const cancel = () => runner.control(ws, { type: "cancel", id });
  return { ws, sent, runner, start, cancel, id };
}

const publicIP = "1.2.3.4";
const answers = fc.array(fc.constantFrom(publicIP, "2606:4700::1", "10.1.2.3", "::1"), {
  maxLength: 4,
});

it("a cancelled DNS lookup cannot dial, answer or cancel a newer HTTP request or tunnel", async () => {
  await fc.assert(
    fc.asyncProperty(
      answers,
      answers,
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (stale, current, tunnel, disconnect, reverse) => {
        const { runner, start, cancel, sent, id } = setup();
        start(!tunnel);
        if (disconnect) {
          runner.disconnect();
        } else {
          cancel();
        }
        start(tunnel);
        start(tunnel);
        expect(lookups).toHaveLength(2);
        const deliverOld = async () => {
          lookups[0]?.resolve(stale.map((address) => ({ address })));
          await setImmediate();
        };
        if (!reverse) {
          await deliverOld();
          expect(sent).toEqual([]);
          expect(peers).toHaveLength(0);
        }
        lookups[1]?.resolve(current.map((address) => ({ address })));
        await setImmediate();
        if (reverse) {
          await deliverOld();
        }
        const allowed =
          current.length > 0 && current.every((ip) => ip === publicIP || ip === "2606:4700::1");
        expect(peers.map((peer) => peer.address)).toEqual(allowed ? [current[0]] : []);
        if (allowed) {
          peers[0]?.emit("error", new Error("upstream offline"));
          await setImmediate();
        }
        expect(sent).toEqual([{ type: allowed ? "failed" : "denied", id }]);
        runner.disconnect();
      },
    ),
  );
});

const method = fc.constantFrom("GET", "HEAD", "POST", "PUT", "PATCH", "OPTIONS", "DELETE");
const forbidden = fc
  .constantFrom(
    "Host",
    "Content-Length",
    "Connection",
    "Transfer-Encoding",
    "Cf-Ray",
    "Proxy-Authorization",
    "X-Forwarded-For",
    "Forwarded",
    "X-Real-IP",
    "Expect",
  )
  .chain((name) => fc.mixedCase(fc.constant(name)));

it("frames uploads independently of supplied headers and drops forwarding and connection metadata", async () => {
  await fc.assert(
    fc.asyncProperty(method, fc.array(forbidden), fc.string(), async (verb, names, value) => {
      const { runner, start, id } = setup();
      start(false, verb, [
        ["X-End-To-End", value],
        ...names.map((name): [string, string] => [name, "ignore"]),
      ]);
      runner.data(id, new Uint8Array());
      lookups[0]?.resolve([{ address: publicIP }]);
      await setImmediate();
      const peer = peers[0];
      const expected = { "X-End-To-End": value, host: "upstream.test" };
      const upload = ["POST", "PUT", "PATCH", "OPTIONS", "DELETE"].includes(verb);
      expect(peer?.headers).toEqual(
        upload ? { ...expected, "transfer-encoding": "chunked" } : expected,
      );
      peer?.emit("error", new Error("closed"));
      await setImmediate();
      runner.disconnect();
    }),
  );
});

it("does not reply after cancellation and releases a paused download on credit or upstream loss", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.constantFrom("cancelNow", "cancelLater", "drain", "lost"),
      fc.nat(WINDOW - 1),
      fc.uint8Array({ minLength: 1, maxLength: 10 }),
      async (tunnel, outcome, credits, bytes) => {
        const { runner, start, cancel, id, sent, ws } = setup();
        start(tunnel);
        lookups[0]?.resolve([{ address: publicIP }]);
        await setImmediate();
        const peer = peers[0];
        if (!peer) {
          throw new Error("No upstream");
        }
        peer.chunks = Array.from({ length: WINDOW * 2 }, (_, index) =>
          Buffer.from([index, ...bytes]),
        );
        if (tunnel) {
          peer.emit("connect");
        } else {
          peer.emit("response", Object.assign(peer, { statusCode: 200, rawHeaders: [] }));
        }
        if (outcome === "cancelNow") {
          cancel();
          await setImmediate();
          expect(sent).toEqual([]);
          return;
        }
        await setImmediate();
        const credit = () => runner.control(ws, { type: "credit", id });
        const frames = peer.chunks.map((chunk) => ({
          sessionId: id,
          payload: new Uint8Array(chunk),
        }));
        const response = { type: "response", id, headers: [], status: 200 };
        expect(sent).toEqual([response, ...frames.slice(0, WINDOW)]);
        for (let i = 0; i < credits; i++) {
          credit();
        }
        await setImmediate();
        const paused = [response, ...frames.slice(0, WINDOW + credits)];
        expect(sent).toEqual(paused);
        if (outcome === "cancelLater") {
          cancel();
          credit();
          await setImmediate();
          expect(sent).toEqual(paused);
        } else if (outcome === "lost") {
          peer.destroy();
          await setImmediate();
          expect(sent).toEqual([...paused, { type: "failed", id }]);
        } else {
          if (!tunnel) {
            peer.complete = true;
            peer.destroy();
          }
          for (let i = credits; i < WINDOW; i++) {
            credit();
          }
          await setImmediate();
          expect(sent).toEqual([response, ...frames, { sessionId: id, payload: new Uint8Array() }]);
        }
        runner.disconnect();
      },
    ),
  );
});

const subnet = fc.boolean().chain((v6) => {
  const width = v6 ? 128 : 32;
  const bits = v6 ? 112 : 24;
  const prefix = v6 ? 0x26_10n : 23n;
  return fc
    .record({
      hostBits: fc.nat(bits - 1),
      suffix: fc.bigInt({ min: 0n, max: (1n << BigInt(bits)) - 1n }),
    })
    .map(({ hostBits, suffix }) => {
      const local = (prefix << BigInt(bits)) | suffix;
      const boundary = 1n << BigInt(hostBits);
      const text = (ip: bigint) =>
        v6
          ? (ip.toString(16).padStart(32, "0").match(/.{4}/g)?.join(":") ?? "")
          : [24n, 16n, 8n, 0n].map((shift) => (ip >> shift) & 255n).join(".");
      return {
        address: text(local),
        netmask: text((1n << BigInt(width)) - boundary),
        family: v6 ? ("IPv6" as const) : ("IPv4" as const),
        cidr: `${text(local)}/${width - hostBits}`,
        inside: text(local ^ (boundary - 1n)),
        outside: text(local ^ boundary),
      };
    });
});

it("excludes the sharing runner's whole local subnet but not the address across its boundary", async () => {
  await fc.assert(
    fc.property(subnet, ({ inside, outside, ...network }) => {
      const local = { ...network, scopeid: 0, mac: "", internal: false };
      const interfaces = { en0: [local] };
      expect(publicAddress(inside, {})).toBe(true);
      expect(publicAddress(inside, interfaces)).toBe(false);
      expect(publicAddress(outside, interfaces)).toBe(true);
      expect(publicAddress(local.address, { en0: [{ ...local, cidr: null }] })).toBe(false);
    }),
  );
});
