import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { e2bRequest } from "../src/e2b-api.ts";
import type { E2bAccess } from "../src/e2b-api.ts";
import { E2bMachine } from "../src/e2b-machine.ts";
import {
  isRemoteLeasePaused,
  isRemoteLeaseRunning,
  normalizeRemoteLease,
  remoteLeaseRenewAt,
  transitionRemoteLease,
} from "../src/remote-machine.ts";
import type { RemoteLease, RemoteLeaseState } from "../src/remote-machine.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("RemoteLease state machine and lazy migration", () => {
  it("lazily migrates legacy { id, cpu, memory, until } records into explicit phases", () => {
    const now = 100_000;
    expect(normalizeRemoteLease(undefined, now)).toBeUndefined();
    expect(normalizeRemoteLease({ id: "a", cpu: 2, memory: 2048, until: null }, now)).toEqual({
      phase: "running",
      id: "a",
      cpu: 2,
      memory: 2048,
      until: null,
    });
    expect(normalizeRemoteLease({ id: "b", cpu: 2, memory: 2048, until: 150_000 }, now)).toEqual({
      phase: "running",
      id: "b",
      cpu: 2,
      memory: 2048,
      until: 150_000,
    });
    expect(normalizeRemoteLease({ id: "c", cpu: 2, memory: 2048, until: 0 }, now)).toEqual({
      phase: "paused",
      id: "c",
      cpu: 2,
      memory: 2048,
    });
    expect(normalizeRemoteLease({ id: "d", cpu: 2, memory: 2048, until: 90_000 }, now)).toEqual({
      phase: "paused",
      id: "d",
      cpu: 2,
      memory: 2048,
    });

    const explicit: RemoteLeaseState = {
      phase: "starting",
      id: "e",
      cpu: 2,
      memory: 2048,
      until: 200_000,
    };
    expect(normalizeRemoteLease(explicit, now)).toBe(explicit);
  });

  it("distinguishes starting, running, paused, and dead across renew outcomes", () => {
    const starting = transitionRemoteLease(undefined, {
      kind: "created",
      id: "vm-1",
      cpu: 2,
      memory: 2048,
      until: 500_000,
    });
    expect(starting).toEqual({
      phase: "starting",
      id: "vm-1",
      cpu: 2,
      memory: 2048,
      until: 500_000,
    });
    expect(isRemoteLeaseRunning(starting, 100_000)).toBe(false);
    expect(isRemoteLeasePaused(starting, 100_000)).toBe(false);
    expect(remoteLeaseRenewAt(starting, 300, 100_000)).toBeUndefined();

    const running = transitionRemoteLease(starting, { kind: "installed" });
    expect(running).toEqual({
      phase: "running",
      id: "vm-1",
      cpu: 2,
      memory: 2048,
      until: 500_000,
    });
    expect(isRemoteLeaseRunning(running, 100_000)).toBe(true);
    expect(isRemoteLeasePaused(running, 100_000)).toBe(false);
    expect(remoteLeaseRenewAt(running, 300, 100_000)).toBe(350_000);

    // Transient 503 keeps the running lease intact (does not mark paused or dead).
    const after503 = transitionRemoteLease(running, { kind: "renewFailed", status: 503 });
    expect(after503).toBe(running);
    expect(isRemoteLeaseRunning(after503, 100_000)).toBe(true);
    expect(isRemoteLeasePaused(after503, 100_000)).toBe(false);

    // 409 transitions to paused.
    const after409 = transitionRemoteLease(running, { kind: "renewFailed", status: 409 });
    expect(after409).toEqual({ phase: "paused", id: "vm-1", cpu: 2, memory: 2048 });
    expect(isRemoteLeaseRunning(after409, 100_000)).toBe(false);
    expect(isRemoteLeasePaused(after409, 100_000)).toBe(true);

    // 404 transitions to dead (neither running nor paused).
    const after404 = transitionRemoteLease(running, { kind: "renewFailed", status: 404 });
    expect(after404).toEqual({ phase: "dead", id: "vm-1", cpu: 2, memory: 2048 });
    expect(isRemoteLeaseRunning(after404, 100_000)).toBe(false);
    expect(isRemoteLeasePaused(after404, 100_000)).toBe(false);
  });
});

describe("RemoteMachine lease integration", () => {
  it("keeps a newly created VM in starting (not running, not paused) until install completes", async () => {
    let stored: RemoteLease | undefined;
    let runningDuringInstall = true;
    let pausedDuringInstall = true;
    let leasePhaseDuringInstall: string | undefined;

    const machine = new E2bMachine({
      load: () => stored,
      save: (next) => {
        stored = next;
      },
      call: async (call) => {
        if (call.action === "create") {
          return Response.json({ id: "vm-new", cpu: 2, memory: 2048 });
        }
        return new Response(null, { status: 204 });
      },
      daemon: async () => {
        runningDuringInstall = machine.running;
        pausedDuringInstall = machine.paused;
        leasePhaseDuringInstall = stored?.phase;
        throw new Error("abort-after-check");
      },
    });

    await expect(machine.start()).rejects.toThrow("abort-after-check");
    expect(runningDuringInstall).toBe(false);
    expect(pausedDuringInstall).toBe(false);
    expect(leasePhaseDuringInstall).toBe("starting");
    expect(stored).toBeUndefined();
    expect(machine.running).toBe(false);
    expect(machine.paused).toBe(false);
  });

  it("destroys a leftover starting lease after a crash before creating a fresh VM", async () => {
    let stored: RemoteLease | undefined = {
      phase: "starting",
      id: "vm-half-installed",
      cpu: 2,
      memory: 2048,
      until: Date.now() + 300_000,
    };
    const calls: Array<string> = [];
    const machine = new E2bMachine({
      load: () => stored,
      save: (next) => {
        stored = next;
      },
      call: async (call) => {
        calls.push(`${call.action}:${"id" in call ? call.id : "new"}`);
        if (call.action === "create") {
          return Response.json({ id: "vm-fresh", cpu: 2, memory: 2048 });
        }
        return new Response(null, { status: 204 });
      },
      daemon: async () => {
        throw new Error("stop-here");
      },
    });

    expect(machine.running).toBe(false);
    expect(machine.paused).toBe(false);
    await expect(machine.start()).rejects.toThrow("stop-here");
    expect(calls).toEqual(["remove:vm-half-installed", "create:new", "remove:vm-fresh"]);
  });

  it("handles renew 404 (dead), 409 (paused), and 503 (still running) without overloading until", async () => {
    vi.useFakeTimers();
    const base = Date.now();

    for (const [status, expectedRunning, expectedPaused, expectedStoredPhase] of [
      [404, false, false, undefined],
      [409, false, true, "paused"],
      [503, true, false, "running"],
    ] as const) {
      let stored: RemoteLease | undefined = {
        phase: "running",
        id: "vm-1",
        cpu: 2,
        memory: 2048,
        until: base + 300_000,
      };
      const machine = new E2bMachine({
        load: () => stored,
        save: (next) => {
          stored = next;
        },
        call: async () => new Response(null, { status }),
        daemon: async () => new Response(),
      });

      vi.setSystemTime(base + 160_000);
      await machine.setInactivityTimeout();

      expect(machine.running).toBe(expectedRunning);
      expect(machine.paused).toBe(expectedPaused);
      expect(stored?.phase).toBe(expectedStoredPhase);
    }
  });

  it("returns 409 and clears E2B access when renew meets an already-paused sandbox", async () => {
    let access: E2bAccess | undefined = { id: "vm", domain: "e2b.app", token: "secret" };
    const control = {
      e2bKey: async () => "account-key",
      ensureE2bTemplate: vi.fn(async () => {}),
      e2bAccess: async (_agent: string, change?: E2bAccess | null) => {
        if (change !== undefined) {
          access = change ?? undefined;
        }
        return access;
      },
    };
    const res = await e2bRequest(
      "agent-1",
      { action: "renew", id: "vm", timeout: 300 },
      control,
      async () => new Response("already paused", { status: 409 }),
    );
    expect(res.status).toBe(409);
    expect(access).toBeUndefined();
  });
});
