import { once } from "node:events";
import { createServer, request } from "node:http";
import type Net from "node:net";
import { connect, createServer as tcpServer, Socket } from "node:net";
import { describe, expect, it, vi } from "vite-plus/test";
import { isDomainAllowed, connectEntry } from "../src/egress-policy.ts";
import { publicAddress, SharedNetwork, upstreamHeaders } from "../cli/network.ts";
import { NetworkStream, WINDOW, FRAME_BYTES } from "../src/network.ts";
import { logEgress } from "../src/egress-log";
import { RunnerNetwork, selectTunnel } from "../src/runner-network.ts";
import {
  connectDestination,
  networkRoute,
  forwardingRunners,
  parseRunnerControlMessage,
  decodeRunnerDataFrame,
} from "../src/runner-protocol.ts";

vi.mock("node:net", async (original) => {
  const net = await original<typeof Net>();
  return { ...net, connect: vi.fn(net.connect) };
});

function socket(send: (data: string | Uint8Array) => void): WebSocket {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the sending side of the socket is exercised.
  return { send, readyState: WebSocket.OPEN } as WebSocket;
}

describe("runner CONNECT", () => {
  it("limits ports only after selecting a connected sharing runner", async () => {
    const home = { sharesNetwork: async (tunnel: boolean) => tunnel };
    for (const [route, online, port, expected] of [
      ["off", true, 8443, "direct"],
      ["on", false, 8443, "direct"],
      ["on", true, 8443, 403],
      ["runner:home", false, 8443, 503],
      ["runner:home", true, 8443, 403],
      ["on", true, 443, home],
      ["runner:home", true, 80, home],
    ] as const) {
      expect(
        await selectTunnel(route, ["home"], port, () =>
          online ? home : { sharesNetwork: async () => false },
        ),
      ).toBe(expected);
    }
    expect(await selectTunnel("on", [], 8443, () => home)).toBe("direct");
  });
  it("records matching structured events and rows for successful and denied connections", async () => {
    const recordEgress = vi.fn(async () => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const [status, bytes] of [
        [200, 1024],
        [403, 0],
      ] as const) {
        const entry = connectEntry("owner", "agent", "example.com", 443, Date.now(), status, bytes);
        await logEgress({ recordEgress }, entry);
        expect(recordEgress).toHaveBeenLastCalledWith(entry);
        expect(log).toHaveBeenLastCalledWith(JSON.stringify({ event: "sandbox_egress", ...entry }));
      }
      expect(recordEgress).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });
  it("canonicalizes a single authority and rejects URL and header syntax", () => {
    expect(connectDestination("EXAMPLE.com:443")).toEqual({ host: "example.com", port: 443 });
    expect(connectDestination("0x7f000001:80")).toEqual({ host: "127.0.0.1", port: 80 });
    expect(connectDestination("[::1]:443")).toEqual({ host: "[::1]", port: 443 });
    for (const authority of [
      "",
      "a:0",
      "a:65536",
      "a:b",
      "https://a:443",
      "a@b:443",
      "a/b:443",
      "a:443?x",
      "a:443\r\nHost: b",
      "a%2fb:443",
    ]) {
      expect(connectDestination(authority), authority).toBeUndefined();
    }
  });
  it("checks the CONNECT authority, not the relay address or a suffix lookalike", () => {
    const allowed = ["example.com", "*.static.example.com"];
    for (const [authority, expected] of [
      ["example.com.:443", true],
      ["img.static.example.com:443", true],
      ["evil-example.com:443", false],
      ["example.com.attacker.test:443", false],
      ["127.1:443", false],
    ] as const) {
      const destination = connectDestination(authority);
      expect(destination && isDomainAllowed(destination.host, allowed), authority).toBe(expected);
    }
    expect(connectEntry("owner", "agent", "example.com", 443, Date.now(), 200, 512)).toMatchObject({
      method: "CONNECT",
      host: "example.com",
      path: ":443",
      bytes: 512,
      allowed: true,
    });
  });
  it("relays opaque bytes, scopes route changes and records both directions on close", () => {
    const relay = new RunnerNetwork();
    let id = "";
    const outbound: Array<Uint8Array> = [];
    const inbound: Array<Uint8Array> = [];
    const daemon = socket((data) => {
      if (typeof data === "string") {
        const message = parseRunnerControlMessage(data);
        if (message?.type === "connect") {
          id = message.id;
        }
      } else {
        const frame = decodeRunnerDataFrame(data);
        if (frame?.sessionId === id) {
          outbound.push(frame.payload);
        }
      }
    });
    const browser = Object.assign(
      new EventTarget(),
      socket((data) => {
        if (typeof data !== "string") {
          inbound.push(data);
        }
      }),
      {
        close() {
          browser.dispatchEvent(new Event("close"));
        },
      },
    );
    const entries: Array<[number, number]> = [];
    relay.tunnel(daemon, browser, "mine", "example.com:443", (status, bytes) =>
      entries.push([status, bytes]),
    );
    relay.control({ type: "response", id, status: 200, headers: [] });
    const up = new Uint8Array([0, 255, 3]);
    const down = new Uint8Array([255, 0]);
    browser.dispatchEvent(new MessageEvent("message", { data: up.buffer }));
    relay.data(id, down);
    expect(outbound).toEqual([up]);
    expect(inbound).toEqual([down]);
    relay.closeTunnels("other");
    expect(entries).toEqual([]);
    relay.closeTunnels("mine");
    relay.disconnect();
    expect(entries).toEqual([[200, 5]]);
  });
  it("releases a paused download on upstream timeout and logs the connection once", async () => {
    const runner = new SharedNetwork();
    const relay = new RunnerNetwork();
    const upstream = new Socket();
    const fixture = tcpServer((client) => {
      client.on("error", () => client.destroy());
      client.write(Buffer.alloc((WINDOW + 2) * FRAME_BYTES));
    });
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    try {
      const address = fixture.address();
      if (!address || typeof address === "string") {
        throw new Error("No fixture port");
      }
      vi.mocked(connect).mockImplementationOnce(() => upstream.connect(address.port, "127.0.0.1"));
      let id = "";
      let frames = 0;
      let bytes = 0;
      const entries: Array<[number, number]> = [];
      const back = socket((data) => {
        if (typeof data === "string") {
          const message = parseRunnerControlMessage(data);
          if (message && "id" in message) {
            relay.control(message);
          }
        } else {
          const frame = decodeRunnerDataFrame(data);
          if (frame) {
            relay.data(frame.sessionId, frame.payload);
          }
        }
      });
      const daemon = socket((data) => {
        const message = parseRunnerControlMessage(String(data));
        if (message?.type === "connect") {
          id = message.id;
          runner.control(back, message);
        }
      });
      const browser = Object.assign(
        new EventTarget(),
        socket((data) => {
          if (typeof data !== "string") {
            frames++;
            bytes += data.length;
          }
        }),
        { close: vi.fn() },
      );
      relay.tunnel(daemon, browser, "mine", "1.1.1.1:443", (status, total) =>
        entries.push([status, total]),
      );
      await vi.waitFor(() => expect(frames).toBe(WINDOW));
      expect(entries).toEqual([]);
      upstream.emit("timeout");
      await vi.waitFor(() => expect(entries).toEqual([[200, bytes]]));
      relay.disconnect();
      expect(browser.close).toHaveBeenCalledTimes(1);
      const reused = vi.fn();
      runner.control(socket(reused), { type: "connect", id, authority: "localhost:22" });
      expect(reused).toHaveBeenCalledWith(JSON.stringify({ type: "denied", id }));
    } finally {
      runner.disconnect();
      relay.disconnect();
      upstream.destroy();
      fixture.close();
    }
  });
  it("refuses private literals, private DNS answers and unsupported ports on the sharing machine", async () => {
    const runner = new SharedNetwork();
    for (const authority of [
      "192.168.0.1:80",
      "127.0.0.1:8799",
      "localhost:443",
      "[::ffff:127.0.0.1]:443",
      "1.1.1.1:22",
    ]) {
      const msg = parseRunnerControlMessage(
        JSON.stringify({ type: "connect", id: "net:connect", authority }),
      );
      if (msg?.type !== "connect") {
        throw new Error("Missing CONNECT");
      }
      const { promise, resolve } = Promise.withResolvers<string>();
      runner.control(
        socket((data) => resolve(String(data))),
        msg,
      );
      expect(parseRunnerControlMessage(await promise), authority).toEqual({
        type: "denied",
        id: msg.id,
      });
      runner.disconnect();
    }
  });
});

describe("runner HTTP relay", () => {
  it("frames every supported upload method independently of incoming length or transfer headers", async () => {
    const fixture = createServer((req, res) => req.pipe(res));
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    try {
      const address = fixture.address();
      if (!address || typeof address === "string") {
        throw new Error("No fixture port");
      }
      const bytes = Buffer.from([0, 1, 42, 255]);
      for (const method of ["DELETE", "OPTIONS", "PATCH", "POST", "PUT"]) {
        const headers = upstreamHeaders(method, "example.org", [
          ["Content-Length", "1"],
          ["Transfer-Encoding", "invalid"],
        ]);
        const sent = request({
          host: "127.0.0.1",
          port: address.port,
          method,
          headers,
          agent: false,
        });
        const echoed = new Promise<Buffer>((resolve, reject) => {
          sent.once("error", reject);
          sent.once("response", (res) => {
            const chunks: Array<Buffer> = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.once("error", reject);
            res.once("end", () => resolve(Buffer.concat(chunks)));
          });
        });
        sent.write(bytes.subarray(0, 2));
        sent.end(bytes.subarray(2));
        expect(await echoed, method).toEqual(bytes);
      }
    } finally {
      fixture.close();
    }
  });
  it("separates a required runner from best effort and off", () => {
    const available = ["home", "other"];
    expect(forwardingRunners("off", available)).toEqual([]);
    expect(forwardingRunners("on", available)).toEqual(["home", "other"]);
    expect(forwardingRunners("runner:home", available)).toEqual(["home"]);
    expect(forwardingRunners("runner:missing", available)).toEqual([]);
    expect(["on", "off", "mac", "runner:On", "bad/id", undefined].map(networkRoute)).toEqual([
      "on",
      "off",
      "runner:mac",
      "runner:on",
      undefined,
      undefined,
    ]);
  });
  it("refuses non-public, mapped, translation and local network addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "0.0.0.0",
      "10.0.0.1",
      "100.100.100.200",
      "169.254.169.254",
      "172.31.0.1",
      "192.168.0.1",
      "192.0.2.1",
      "198.18.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "168.63.129.16",
      "::1",
      "::ffff:7f00:1",
      "64:ff9b::a9fe:a9fe",
      "fe80::1%en0",
      "fc00::1",
      "2002:7f00:1::",
      "2001:db8::1",
      "ff00::1",
    ]) {
      expect(publicAddress(ip, {}), ip).toBe(false);
    }
    expect(publicAddress("2606:4700:4700::1111", {})).toBe(true);
    expect(publicAddress("1.1.1.1", {})).toBe(true);
    expect(
      publicAddress("1.1.1.1", {
        en0: [
          {
            family: "IPv4",
            address: "1.1.1.3",
            netmask: "255.255.255.0",
            cidr: "1.1.1.3/24",
            mac: "",
            internal: false,
          },
        ],
      }),
    ).toBe(false);
  });
  it("returns a denial over the real framed transport without opening a socket", async () => {
    const runner = new SharedNetwork();
    const relay = new RunnerNetwork();
    const back = socket((data) => {
      if (typeof data !== "string") {
        throw new Error("unexpected response");
      }
      const msg = parseRunnerControlMessage(data);
      if (msg && "id" in msg) {
        relay.control(msg);
      }
    });
    const out = socket((data) => {
      if (typeof data === "string") {
        const msg = parseRunnerControlMessage(data);
        if (msg && "id" in msg) {
          runner.control(back, msg);
        }
      } else {
        const frame = decodeRunnerDataFrame(data);
        if (frame) {
          runner.data(frame.sessionId, frame.payload);
        }
      }
    });
    for (const url of [
      "http://192.168.0.1/",
      "http://127.0.0.1:8799/",
      "http://0x7f000001/",
      "http://[::ffff:127.0.0.1]/",
    ]) {
      const response = await relay.fetch(out, new Request(url));
      expect(response.status).toBe(403);
    }
  });
  it("returns redirects to the sandbox, preserves separate cookies and propagates cancellation", async () => {
    const relay = new RunnerNetwork();
    let canceled = false;
    const transport = socket((data) => {
      if (typeof data !== "string") {
        return;
      }
      const message = parseRunnerControlMessage(data);
      if (message?.type === "cancel") {
        canceled = true;
      }
      if (message?.type === "request") {
        relay.control({
          type: "response",
          id: message.id,
          status: 302,
          headers: [
            ["location", "http://192.168.0.1/"],
            ["set-cookie", "a=one"],
            ["set-cookie", "b=two"],
          ],
        });
      }
    });
    const response = await relay.fetch(transport, new Request("https://example.com/"));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://192.168.0.1/");
    expect(response.headers.getSetCookie()).toEqual(["a=one", "b=two"]);
    await response.body?.cancel("navigated away");
    expect(canceled).toBe(true);
  });
  it("fails pending requests if a sharing runner disconnects or sends a body before headers", async () => {
    const relay = new RunnerNetwork();
    const request = new Request("https://example.com");
    const pending = relay.fetch(
      socket(() => {}),
      request,
    );
    relay.disconnect();
    expect((await pending).status).toBe(502);
    const broken = socket((data) => {
      const message = typeof data === "string" ? parseRunnerControlMessage(data) : undefined;
      if (message?.type === "request") {
        relay.data(message.id, new Uint8Array());
      }
    });
    expect((await relay.fetch(broken, request)).status).toBe(502);
  });
  it("streams beyond the credit window, including a slow reader", async () => {
    let credits = 0;
    const receiving = new NetworkStream(
      socket(() => {
        credits++;
        sending.credit();
      }),
      "net:test",
      () => {},
    );
    const sending = new NetworkStream(
      socket((data) => {
        if (typeof data === "string") {
          throw new Error("unexpected control");
        }
        const frame = decodeRunnerDataFrame(data);
        if (frame) {
          receiving.receive(frame.payload);
        }
      }),
      "net:test",
      () => {},
    );
    const payload = new Uint8Array(3_000_000).fill(42);
    const writing = sending.write(payload).then(() => sending.end());
    await Promise.resolve();
    const reader = receiving.body.getReader();
    const chunks: Array<Uint8Array> = [];
    expect(credits).toBe(0);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      if (chunks.length === WINDOW) {
        expect(value.length).toBe(FRAME_BYTES);
        expect(credits).toBe(WINDOW);
      }
    }
    await writing;
    expect(Buffer.concat(chunks).equals(payload)).toBe(true);
  });
});
