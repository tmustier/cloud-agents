import { it, expect } from "vite-plus/test";
import { encodeRunnerDataFrame } from "../src/runner-protocol.ts";
import {
  agentOnReady,
  attachmentOnClosing,
  bridge,
  daemonOnHello,
  hello,
  online,
  readAttachment,
  request,
  tokenHash,
} from "./runner-bridge-fixture.ts";

it.each(["close", "error", "disconnect", "reconnect"] as const)(
  "ends both ready and waiting sessions on daemon %s",
  async (event) => {
    const { runner, upgrade } = bridge();
    expect((await runner.fetch(request("a"))).status).toBe(503);
    const daemon = await upgrade();
    await daemon.message(runner, hello);
    expect(runner.sharesNetwork(true)).toBe(true);
    const pending = runner.route(new Request("https://example.com/"));
    const a = await upgrade("a");
    const b = await upgrade("b");
    await a.message(runner, "ready");
    if (event === "reconnect") {
      await upgrade();
    } else if (event === "disconnect") {
      await runner.disconnect("runner revoked");
    } else {
      await daemon.end(runner, event, "é".repeat(61) + "!");
    }
    expect(daemon.readyState).not.toBe(WebSocket.OPEN);
    expect(a.readyState).toBe(WebSocket.CLOSING);
    expect(b.readyState).toBe(WebSocket.CLOSING);
    expect((await pending).status).toBe(502);
    expect(runner.sharesNetwork()).toBe(false);
    expect(runner.isOnline()).toBe(event === "reconnect");
    if (event === "disconnect") {
      await daemon.message(runner, hello);
      await daemon.end(runner, "close");
    }
    expect(online()).toEqual([true, true, event === "reconnect"]);
    if (event !== "reconnect") {
      expect((await runner.fetch(request("c"))).status).toBe(503);
    }
  },
);

it("does not admit sessions while a closing daemon remains in the hibernation registry", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  daemon.close(1000, "leaving");
  expect(runner.isOnline()).toBe(false);
  expect((await runner.fetch(request("a"))).status).toBe(503);
});

it("closes only the named session even with a long pi-env error", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  const a = await upgrade("a");
  const b = await upgrade("b");
  await a.message(runner, "ready");
  await b.message(runner, "ready");
  await daemon.message(
    runner,
    JSON.stringify({ type: "close", sessionId: "a", reason: "é".repeat(80) }),
  );
  expect(a.reason).toBe("é".repeat(61));
  expect(b.readyState).toBe(WebSocket.OPEN);
  expect(runner.isOnline()).toBe(true);
});

for (const first of ["daemon", "agent"]) {
  it.each(["close", "error"] as const)(
    `ignores old messages and late %s callbacks (${first} first) after a reconnect and wake`,
    async (event) => {
      const { upgrade, wake } = bridge();
      const oldDaemon = await upgrade();
      const oldAgent = await upgrade("a");
      const daemon = await upgrade();
      const agent = await upgrade("a");
      const runner = wake();
      const bytes = new Uint8Array([1, 2, 3]);
      const frame = encodeRunnerDataFrame("a", bytes);
      await oldAgent.message(runner, "ready");
      await oldAgent.message(runner, bytes.buffer);
      await oldDaemon.message(runner, hello);
      await oldDaemon.message(runner, frame.slice().buffer);
      await oldDaemon.message(runner, JSON.stringify({ type: "close", sessionId: "a" }));
      const order = first === "daemon" ? [oldDaemon, oldAgent] : [oldAgent, oldDaemon];
      for (const socket of order) {
        await socket.end(runner, event);
      }
      expect(online()).toEqual([true, true]);
      expect(runner.isOnline()).toBe(true);
      expect(agent.readyState).toBe(WebSocket.OPEN);
      expect(agent.sent).toEqual([]);
      expect(daemon.sent).toEqual([]);
      await agent.message(runner, "ready");
      await agent.message(runner, "ready");
      await agent.message(runner, bytes.buffer);
      await daemon.message(runner, frame.slice().buffer);
      expect(agent.sent).toEqual([bytes]);
      expect(daemon.sent).toEqual([{ type: "open", sessionId: "a", token: "token" }, frame]);
      await agent.end(runner, event);
      expect(daemon.sent.at(-1)).toEqual({
        type: "close",
        sessionId: "a",
        reason: event === "close" ? "closed" : "socket error",
      });
    },
  );
}

it("disconnects a hibernated daemon when its tokenHash no longer matches Control.runnerTokenHash", async () => {
  const { runner, upgrade, wake } = bridge();
  const daemon = await upgrade();
  await daemon.message(runner, hello);
  expect(runner.isOnline()).toBe(true);

  // Rotate token on Control without calling Runner.disconnect (simulating a failed RPC).
  tokenHash.mockResolvedValue("rotated-new-hash");
  const woken = wake();
  expect((await woken.fetch(request("a"))).status).toBe(503);
  expect(daemon.readyState).not.toBe(WebSocket.OPEN);
});

it("drops binary agent frames arriving before ready and forwards them once ready", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  await daemon.message(runner, hello);
  const agent = await upgrade("a");

  const early = new Uint8Array([9, 8, 7]);
  await agent.message(runner, early.slice().buffer);
  expect(daemon.sent).toEqual([]);

  await agent.message(runner, "ready");
  const live = new Uint8Array([1, 2, 3]);
  await agent.message(runner, live.slice().buffer);
  expect(daemon.sent).toEqual([
    { type: "open", sessionId: "a", token: "token" },
    encodeRunnerDataFrame("a", live),
  ]);
});

it("preserves tokenHash across hibernation and migrates legacy attachments without phase", () => {
  const legacyDaemon = {
    deserializeAttachment: () => ({
      role: "daemon",
      epoch: 3,
      owner: "ada",
      runnerId: "mac",
      tokenHash: "hash-abc",
      connectedAt: 1000,
      network: true,
      connect: false,
    }),
  };
  const daemon = readAttachment(legacyDaemon);
  expect(daemon).toEqual({
    role: "daemon",
    phase: "ready",
    epoch: 3,
    owner: "ada",
    runnerId: "mac",
    tokenHash: "hash-abc",
    connectedAt: 1000,
    network: true,
    connect: false,
  });
  if (daemon?.role === "daemon") {
    const updated = daemonOnHello({ ...daemon, phase: "connecting" }, ["network", "connect"]);
    expect(updated.phase).toBe("ready");
    expect(updated.tokenHash).toBe("hash-abc");
    expect(updated.connect).toBe(true);
    expect(attachmentOnClosing(updated).phase).toBe("closing");
  }

  const legacyAgent = {
    deserializeAttachment: () => ({
      role: "agent",
      epoch: 3,
      sessionId: "s1",
      token: "tok",
      opened: false,
    }),
  };
  const agent = readAttachment(legacyAgent);
  expect(agent).toEqual({
    role: "agent",
    phase: "connecting",
    epoch: 3,
    sessionId: "s1",
    token: "tok",
  });
  if (agent?.role === "agent") {
    const first = agentOnReady(agent);
    expect(first.shouldOpen).toBe(true);
    expect(first.next.phase).toBe("ready");
    const second = agentOnReady(first.next);
    expect(second.shouldOpen).toBe(false);
  }
});

it("does not emit duplicate close or presence updates on error followed by close", async () => {
  const { runner, upgrade } = bridge();
  const daemon = await upgrade();
  await daemon.message(runner, hello);
  const agent = await upgrade("a");
  await agent.message(runner, "ready");
  await agent.end(runner, "error");
  await agent.end(runner, "close");
  const closes = daemon.sent.filter(
    (msg) => typeof msg === "object" && msg !== null && "type" in msg && msg.type === "close",
  );
  expect(closes).toHaveLength(1);
});
