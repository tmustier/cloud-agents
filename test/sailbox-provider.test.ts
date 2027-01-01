import { expect, it, vi } from "vite-plus/test";
import { Control, fake, nodeState } from "./node-worker.ts";
import { SecretStore } from "../src/secret-store.ts";
import { SAILBOX_NO_KEY, SAILBOX_UNSUPPORTED } from "../src/sandbox-provider.ts";
import { SailboxMachine } from "../src/sailbox-machine.ts";
import { parseJsonObject } from "../src/parse.ts";
import type { RemoteLease } from "../src/remote-machine.ts";

const unexpected = async () => {
  throw new Error("unexpected bootstrap");
};

const SERVICE_REPO = "example/cloud-agents";
const owner = "ada";
const env = fake<Env>({
  OWNER: owner,
  TIME_ZONE: "UTC",
  PROFILE_KEY: "ab".repeat(32),
  SERVICE_REPO,
});
const input = { owner, requester: owner, name: "one", task: "work", model: "test" };
it("moves the dedicated Sailbox benchmark credential, not unrelated request or repository credentials, into Control", () => {
  const state = nodeState("control");
  const control = new Control(state, env);
  const secrets = new SecretStore(state.storage.sql);
  const name = "SAIL_API_KEY";
  const use = {
    kind: "proxy" as const,
    hosts: ["api.sailresearch.com", "sailbox-api.sailresearch.com"],
    header: "Authorization: Bearer {secret}",
  };
  const seed = (repo: string, how: unknown, value = "the-key") => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO secrets (repo, name, how, value, updated_at, shared) VALUES (?, ?, ?, ?, 1, NULL)",
      repo,
      name,
      JSON.stringify(how),
      value,
    );
  };
  seed("some/other-project", use);
  seed(SERVICE_REPO, { ...use, hosts: ["api.sailresearch.com"] });
  expect(control.sailboxKey()).toBeUndefined();
  seed(SERVICE_REPO, { ...use, header: "X-API-Key: {secret}" });
  expect(control.sailboxKey()).toBeUndefined();
  seed(SERVICE_REPO, use);
  expect(control.sandboxProvider()).toEqual({
    provider: "cloudflare",
    hasKey: false,
    hasSailboxKey: true,
  });
  expect(control.sailboxKey()).toBe("the-key");
  expect(secrets.forRepo(SERVICE_REPO)).toEqual([]);
  expect(secrets.forRepo("some/other-project")).toHaveLength(1);
  control.deleteCredential(owner, "sailbox");
  expect(control.sailboxKey()).toBeUndefined();
});
it("pins proxy networking across default changes, replay, credential removal and owner restarts", () => {
  const state = nodeState("control");
  let c = new Control(state, env);
  const pick = { ...input, sandboxProvider: "sailbox" as const };
  expect(() => c.spawnAgent(pick)).toThrow(SAILBOX_NO_KEY);
  c.putCredential(owner, "sailbox", { type: "api_key", key: "example" });
  expect(c.setSandboxProvider("sailbox")).toMatchObject({
    provider: "sailbox",
    hasSailboxKey: true,
  });
  c = new Control(state, env);
  const request = { ...input, requestId: "once", allowedDomains: ["github.com"] };
  const first = c.spawnAgent(request).record;
  expect(first).toMatchObject({
    sandboxProvider: "sailbox",
    sandboxEgress: "proxy",
    allowedDomains: ["github.com"],
  });
  expect(c.spawnAgent({ ...input, network: "on" }).record.sandboxProvider).toBe("cloudflare");
  expect(() => c.spawnAgent({ ...pick, network: "on" })).toThrow(SAILBOX_UNSUPPORTED);
  expect(() => c.spawnAgent({ ...pick, target: "runner:home" })).toThrow(SAILBOX_UNSUPPORTED);
  expect(() => c.spawnAgent({ ...pick, model: "antigravity/whatever" })).toThrow(
    SAILBOX_UNSUPPORTED,
  );
  c.deleteCredential(owner, "sailbox");
  expect(c.defaultSandboxProvider()).toBe("cloudflare");
  c.setSandboxProvider("cloudflare");
  expect(c.spawnAgent(request)).toMatchObject({
    created: false,
    record: { id: first.id, sandboxProvider: "sailbox", sandboxEgress: "proxy" },
  });
});
it("resumes a sleeping Sailbox without reinstalling, renewing or billing the memory limit", async () => {
  let lease: RemoteLease | undefined = { id: "a", memory: 3072, cpu: 2, until: 0 };
  const call = vi.fn(async () => Response.json({ id: "a", memory: 3072, cpu: 2 }));
  const machine = new SailboxMachine({
    load: () => lease,
    save: (value) => {
      lease = value;
    },
    call,
    daemon: unexpected,
    squashfuse: unexpected,
    runtime: unexpected,
  });
  expect(machine.paused).toBe(true);
  expect(await machine.start()).toBe("resumed");
  expect(machine.running).toBe(true);
  expect(machine.memoryTier.memoryMib).toBe(3072);
  expect(machine.renewAt).toBeUndefined();
  expect(machine.allocation()).toBeUndefined();
  await machine.setInactivityTimeout();
  await machine.pause();
  await machine.destroy();
  expect(lease).toBeUndefined();
  expect(call.mock.calls).toEqual([
    [{ action: "connect", id: "a" }],
    [{ action: "pause", id: "a" }],
    [{ action: "remove", id: "a" }],
  ]);
});

it("unpins a vanished Sailbox when opening its guest tunnel fails after a Worker restart", async () => {
  const save = vi.fn();
  const machine = new SailboxMachine({
    load: () => ({ id: "sb_gone", memory: 2048, cpu: 2, until: null }),
    save,
    call: async (call) => {
      expect(call).toEqual({ action: "connect", id: "sb_gone" });
      return new Response(null, { status: 404 });
    },
    daemon: unexpected,
    squashfuse: unexpected,
    runtime: unexpected,
  });
  await machine.configure({ routed: false, egress: () => fake<Fetcher>({}) });
  vi.useFakeTimers();
  const failed = expect(machine.ensureNetwork()).rejects.toThrow("cannot tunnel");
  await vi.runAllTimersAsync();
  await failed;
  vi.useRealTimers();
  expect(machine.running).toBe(false);
  expect(machine.paused).toBe(false);
  expect(save).toHaveBeenCalledWith(undefined);
});

it("does not record a failed pause as stopped", async () => {
  const save = vi.fn();
  const machine = new SailboxMachine({
    load: () => ({ id: "sb_a", memory: 2048, cpu: 2, until: null }),
    save,
    call: async () => new Response(null, { status: 503 }),
    daemon: unexpected,
    squashfuse: unexpected,
    runtime: unexpected,
  });
  await expect(machine.pause()).rejects.toThrow("pause failed (HTTP 503)");
  expect(machine.running).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it("gives a running or sleeping Sailbox more in place, without replacing it", async () => {
  let lease: RemoteLease | undefined = { id: "a", memory: 2048, cpu: 2, until: null };
  const calls: Array<unknown> = [];
  let has = { cpu: 2, memory: 2048 };
  let refuses = false;
  const machine = new SailboxMachine({
    load: () => lease,
    save: (value) => {
      lease = value;
    },
    call: async (call) => {
      if (call.action === "process") {
        calls.push("process");
        return new Response(null, { status: 503 });
      }
      calls.push(call);
      if (call.action === "pause") {
        return new Response(null, { status: 204 });
      }
      if (call.action === "connect" && call.atLeast && !refuses) {
        has = { cpu: call.atLeast.cpu, memory: call.atLeast.memoryMib };
      }
      return Response.json({ id: "a", ...has });
    },
    daemon: unexpected,
    squashfuse: unexpected,
    runtime: unexpected,
  });
  Object.defineProperty(machine, "run", {
    value: async () => ({ exitCode: Promise.resolve(0) }),
  });
  expect(await machine.grow("compact")).toBe(false);
  expect(calls).toEqual([]);
  refuses = true;
  expect(await machine.grow("large")).toBe(false);
  refuses = false;
  expect(await machine.grow("large")).toBe(true);
  expect(machine.memoryTier).toEqual({ size: "large", memoryMib: 8192, vcpu: 4 });
  await machine.pause();
  expect(await machine.start("huge")).toBe("resumed");
  expect(machine.memoryTier).toEqual({ size: "huge", memoryMib: 16_384, vcpu: 8 });
  expect(calls).toContainEqual({
    action: "connect",
    id: "a",
    atLeast: { cpu: 8, memoryMib: 16_384, diskGb: 30 },
  });
  expect(calls).not.toContainEqual(expect.objectContaining({ action: "remove" }));
});

it("opens one input stream for a process that is written to, and none for another", async () => {
  const open = vi.fn(async (_id: string, _exec: string) => undefined);
  const execs: Array<unknown> = [];
  const machine = new SailboxMachine({
    load: () => ({ id: "sb_a", memory: 2048, cpu: 2, until: null }),
    save: () => {},
    call: async (call) => {
      if (call.action !== "process") {
        throw new Error("unexpected call");
      }
      if (call.request.method === "PUT") {
        return Response.json({ accepted_through: 2 });
      }
      const { idempotency_key: exec } = parseJsonObject(await call.request.text());
      execs.push(exec);
      return new Response(
        new ReadableStream<Uint8Array>({
          start: (events) =>
            events.enqueue(
              Buffer.from(`${JSON.stringify({ type: "started", exec_request_id: exec })}\n`),
            ),
        }),
      );
    },
    daemon: unexpected,
    squashfuse: unexpected,
    runtime: unexpected,
    input: open,
  });
  await machine.exec(["true"]);
  const daemon = await machine.exec(["cat"], { stdin: "pipe" });
  await daemon.stdin?.getWriter().write(Buffer.from("hi"));
  expect(open.mock.calls).toEqual([["sb_a", execs[1]]]);
});
