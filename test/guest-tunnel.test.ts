import { describe, it, expect } from "vite-plus/test";
import { parseJsonObject } from "../src/parse";
import { frame, ready, start, fixture } from "./guest-tunnel-fixture.ts";

describe("guest HTTP tunnel", () => {
  it("keeps authenticated upgrades in Egress and streams messages in both directions", async () => {
    const sent: Array<unknown> = [];
    const socket = Object.assign(new EventTarget<WebSocketEventMap>(), {
      accept() {},
      send(data: unknown) {
        sent.push(data);
      },
      close() {
        sent.push("closed");
      },
      readyState: WebSocket.OPEN,
    });
    const requests: Array<Request> = [];
    const io = fixture(async (request) => {
      requests.push(request);
      if (request.headers.get("authorization") !== "Bearer test") {
        return new Response(null, { status: 403 });
      }
      return Object.defineProperties(new Response(), {
        webSocket: { value: socket },
        status: { value: 101 },
      });
    });
    const headers: Array<[string, string]> = [
      ["Connection", "Upgrade"],
      ["Upgrade", "websocket"],
      ["Origin", "https://browser.test"],
      ["Sec-WebSocket-Extensions", "permessage-deflate"],
      ["Sec-WebSocket-Protocol", "chat"],
    ];
    await io.guest.write(
      Buffer.concat([
        ready,
        start(1, { headers: [...headers, ["Authorization", "Bearer test"]] }),
        frame(1, "E"),
        start(2, { headers }),
        frame(2, "E"),
      ]),
    );
    const rejected = await io.wait(2, "E");
    expect(parseJsonObject(rejected[0]?.data.toString() ?? "")).toMatchObject({ status: 403 });
    await io.wait(1, "H");
    expect(Object.fromEntries(requests[0]?.headers ?? [])).toEqual({
      authorization: "Bearer test",
      origin: "https://browser.test",
      upgrade: "websocket",
      "sec-websocket-protocol": "chat",
    });
    await io.guest.write(
      Buffer.concat([frame(1, "T", Buffer.from("hello")), frame(1, "B", Buffer.of(1, 2))]),
    );
    socket.dispatchEvent(new MessageEvent("message", { data: new Uint8Array(262_145).buffer }));
    socket.dispatchEvent(new MessageEvent("message", { data: "answer" }));
    socket.dispatchEvent(new CloseEvent("close", { code: 1000, reason: "ok" }));
    const replies = await io.wait(1, "E");
    expect(replies.map((m) => m.type)).toEqual(["H", "b", "B", "T", "C", "E"]);
    expect(replies[3]?.data.toString()).toBe("answer");
    expect(replies[4]?.data).toEqual(Buffer.of(3, 232, 111, 107));
    expect(sent).toEqual(["hello", Buffer.of(1, 2), "closed"]);
    await io.close();
  });
  it("streams interleaved binary uploads, strips hop headers and returns cookies and redirects intact", async () => {
    const received = Promise.withResolvers<Request>();
    const first = Promise.withResolvers<Uint8Array>();
    const io = fixture(async (request) => {
      if (!request.body) {
        return new Response(null, { status: 204 });
      }
      received.resolve(request);
      const stream: ReadableStream<Uint8Array> = request.body;
      const chunks = [];
      for await (const chunk of stream) {
        first.resolve(chunk);
        chunks.push(chunk);
      }
      return new Response(Buffer.concat(chunks), {
        status: 307,
        headers: [
          ["location", "https://other.test/"],
          ["content-length", "42"],
          ["content-encoding", "gzip"],
          ["connection", "foo"],
          ["foo", "gone"],
          ["transfer-encoding", "chunked"],
          ["set-cookie", "a=1"],
          ["set-cookie", "b=2"],
        ],
      });
    });
    const high = 0xff_ff_ff_ff;
    const q = start(high, {
      method: "POST",
      body: true,
      headers: [
        ["Connection", "x-test, Upgrade"],
        ["X-test", "gone"],
        ["upgrade", "websocket"],
        ["Host", "other.test"],
        ["Transfer-Encoding", "chunked"],
        ["Expect", "100-continue"],
        ["Content-Length", "4"],
        ["Proxy-Authorization", "no"],
        ["X-Browser-Connect", "no"],
        ["Origin", "https://example.org"],
      ],
    });
    for (const b of Buffer.concat([ready, q])) {
      await io.guest.write(Buffer.of(b));
    }
    await io.ready;
    await io.guest.write(frame(high, "D", Buffer.of(0, 255)));
    const request = await received.promise;
    expect(request.redirect).toBe("manual");
    expect([...request.headers]).toEqual([["origin", "https://example.org"]]);
    expect([...(await first.promise)]).toEqual([0, 255]);
    await io.guest.write(Buffer.concat([start(2), frame(2, "E")]));
    expect((await io.wait(2, "E")).map((m) => m.type)).toEqual(["H", "E"]);
    await io.guest.write(Buffer.concat([frame(high, "D", Buffer.of(2, 3)), frame(high, "E")]));
    const result = await io.wait(high, "E");
    expect(result.map((m) => m.type)).toEqual(["H", "D", "E"]);
    expect(parseJsonObject(result[0]?.data.toString() ?? "")).toEqual({
      status: 307,
      headers: [
        ["location", "https://other.test/"],
        ["set-cookie", "a=1"],
        ["set-cookie", "b=2"],
      ],
    });
    expect(result[1]?.data).toEqual(Buffer.of(0, 255, 2, 3));
    expect(io.writes).toHaveLength(2);
    await io.close();
  });
  it("bounds read-ahead while envd is stalled, splitting only the payload", async () => {
    let pulls = 0;
    const gate = Promise.withResolvers<void>();
    const io = fixture(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(Buffer.alloc(300_000, ++pulls));
              if (pulls === 20) {
                controller.close();
              }
            },
          }),
        ),
      () => gate.promise,
    );
    await io.guest.write(Buffer.concat([ready, start(1), frame(1, "E")]));
    await io.wait(1, "D");
    expect(pulls).toBeLessThan(20);
    gate.resolve();
    const result = await io.wait(1, "E");
    const data = result.filter((m) => m.type === "D").map((m) => m.data);
    expect(Math.max(...data.map((b) => b.length))).toBe(256 * 1024);
    expect(
      Buffer.concat(data).equals(
        Buffer.concat(Array.from({ length: 20 }, (_, i) => Buffer.alloc(300_000, i + 1))),
      ),
    ).toBe(true);
    expect(Math.max(...io.writes)).toBeLessThanOrEqual(1024 * 1024);
    expect(io.writes.length).toBeLessThan(12);
    await io.close();
  });
  it("flushes an open stream and aborts requests and response readers on X and EOF", async () => {
    const signals: Array<AbortSignal> = [];
    const cancelled = Promise.withResolvers<void>();
    const io = fixture(async (request) => {
      signals.push(request.signal);
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(Buffer.of(7));
          },
          cancel() {
            cancelled.resolve();
          },
        }),
      );
    });
    await io.guest.write(Buffer.concat([ready, start(1), frame(1, "E")]));
    await io.wait(1, "D");
    await io.guest.write(Buffer.concat([frame(1, "X"), start(2), frame(2, "E")]));
    await cancelled.promise;
    await io.wait(2, "D");
    expect(signals.map((s) => s.aborted)).toEqual([true, false]);
    await io.close();
    expect(signals[1]?.aborted).toBe(true);
  });
  it("isolates invalid metadata, early responses and upstream failures", async () => {
    const urls: Array<string> = [];
    const io = fixture(async (request) => {
      urls.push(request.url);
      if (request.url.endsWith("/6")) {
        throw new Error("private");
      }
      if (request.url.endsWith("/7")) {
        return new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error("private"));
            },
          }),
        );
      }
      return new Response(null, { status: 403 });
    });
    await io.guest.write(
      Buffer.concat([
        ready,
        start(1, { url: "file:///a" }),
        start(2, { headers: [["abc", false]] }),
        start(3, {
          headers: [
            ["Connection", "origin"],
            ["Origin", "x"],
          ],
        }),
        frame(4, "Q", Buffer.of(0xff)),
        start(5, { method: "POST", body: true }),
        start(6),
        start(7),
      ]),
    );
    await io.wait(5, "E");
    await io.guest.write(
      Buffer.concat([frame(5, "D", Buffer.of(7)), frame(5, "E"), start(8), frame(8, "E")]),
    );
    await io.wait(8, "E");
    expect(urls).toEqual([5, 6, 7, 8].map((id) => `https://example.org/${id}`));
    expect(io.messages.filter((m) => m.type === "X").map((m) => [m.id, m.data.length])).toEqual(
      [1, 2, 3, 4, 6, 7].map((id) => [id, 0]),
    );
    expect(io.broken.filter(({ host }) => host === "example.org")).toEqual([
      { host: "example.org", bytes: 0, ms: expect.any(Number), error: new Error("private") },
      { host: "example.org", bytes: 0, ms: expect.any(Number), error: new Error("private") },
    ]);
    await io.close();
  });
  it("ends a response that is shorter than its length as broken, except HEAD and compressed ones", async () => {
    const io = fixture(async (request) => {
      const { pathname } = new URL(request.url);
      const headers = new Headers({ "content-length": pathname === "/2" ? "3" : "9" });
      if (pathname === "/3") {
        headers.set("content-encoding", "gzip");
      }
      return new Response(pathname === "/4" ? null : "abc", { headers });
    });
    await io.guest.write(
      Buffer.concat([ready, start(1), start(2), start(3), start(4, { method: "HEAD" })]),
    );
    await io.wait(1, "X");
    for (const id of [2, 3, 4]) {
      await io.wait(id, "E");
    }
    expect(io.broken).toEqual([
      expect.objectContaining({ bytes: 3, error: new Error("Response ended at 3 of 9 bytes") }),
    ]);
    await io.close();
  });
  it("cancels unread uploads without blocking another request", async () => {
    const requests: Array<Request> = [];
    const io = fixture(async (request) => {
      requests.push(request);
      if (request.body) {
        await new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => resolve());
        });
      }
      return new Response(null, { status: 204 });
    });
    await io.guest.write(
      Buffer.concat([
        ready,
        start(1, { method: "POST", body: true }),
        frame(1, "D", Buffer.of(1)),
        frame(1, "D", Buffer.of(2)),
        frame(1, "X"),
        start(2),
        frame(2, "E"),
      ]),
    );
    await io.wait(2, "E");
    await io.close();
    expect(requests.map((r) => r.signal.aborted)).toEqual([true, false]);
    expect(io.messages.map((m) => m.id)).toEqual([2, 2]);
  });
  it("reports both handshake and transport failures", async () => {
    const io = fixture(async () => new Response());
    const results = Promise.allSettled([io.ready, io.closed]);
    await io.guest.close();
    expect((await results).map((r) => r.status)).toEqual(["rejected", "rejected"]);
    const broken = fixture(
      async () => new Response(),
      async () => {
        throw new Error("broken pipe");
      },
    );
    await broken.guest.write(Buffer.concat([ready, start(1)]));
    await expect(broken.closed).rejects.toThrow("broken pipe");
  });
  it.each([
    frame(0, "Y"),
    frame(1, "?"),
    frame(1, "E", Buffer.of(1)),
    frame(1, "D", Buffer.alloc(262_145)),
    Buffer.alloc(9),
    start(1).subarray(0, 8),
    start(1).subarray(0, 12),
  ])("rejects invalid or truncated framing %#", async (bad) => {
    const io = fixture(async () => new Response());
    await io.guest.write(Buffer.concat([ready, bad]));
    await io.ready;
    const closed = expect(io.closed).rejects.toThrow(/guest/);
    await Promise.allSettled([io.guest.close()]);
    await closed;
  });
});
