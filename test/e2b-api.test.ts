import { expect, it, vi } from "vite-plus/test";
import { e2bRequest } from "../src/e2b-api";
import type { E2bAccess } from "../src/e2b-api";
import { E2bMachine } from "../src/e2b-machine";
import type { E2bLease } from "../src/e2b-machine";

function authority() {
  let login: E2bAccess | undefined;
  return {
    e2bKey: async () => "account-key",
    e2bAccess: async (_agent: string, change?: E2bAccess | null) => {
      if (change !== undefined) {
        login = change ?? undefined;
      }
      return login;
    },
  };
}
const create = { action: "create", attempt: "one", timeout: 300 } as const;
const session = { sandboxID: "vm", envdAccessToken: "private", cpuCount: 2, memoryMB: 512 };
const processCall = (id: string) => ({
  action: "process" as const,
  id,
  request: new Request("https://envd.internal/process.Process/Start", {
    method: "POST",
    body: "data",
  }),
});
it("isolates E2B account and machine keys, disables public traffic, and drops login on pause", async () => {
  const control = authority();
  const sent: Array<Request> = [];
  const send: typeof fetch = async (input, init) => {
    sent.push(new Request(input, init));
    return sent.length === 1 ? Response.json(session) : new Response(null, { status: 204 });
  };
  const start = await e2bRequest("test", create, control, send);
  expect(await start.json()).toEqual({ id: "vm", cpu: 2, memory: 512 });
  expect(sent[0]?.headers.get("x-api-key")).toBe("account-key");
  expect(sent[0]?.headers.has("x-access-token")).toBe(false);
  expect(await sent[0]?.json()).toMatchObject({
    allow_internet_access: false,
    network: { allowPublicTraffic: false },
    autoPause: true,
    autoPauseMemory: true,
  });
  expect((await e2bRequest("test", processCall("wrong"), control, send)).status).toBe(403);
  await e2bRequest("test", processCall("vm"), control, send);
  expect(sent[1]?.url).toBe("https://49983-vm.e2b.app/process.Process/Start");
  expect(sent[1]?.headers.get("x-access-token")).toBe("private");
  expect(sent[1]?.headers.has("x-api-key")).toBe(false);
  await e2bRequest("test", { action: "pause", id: "vm" }, control, send);
  expect((await e2bRequest("test", processCall("vm"), control, send)).status).toBe(403);
  expect(sent).toHaveLength(3);
});
it("rejects foreign envd origins and reports only status on management errors", async () => {
  const control = authority();
  await expect(
    e2bRequest("test", create, control, async () =>
      Response.json({ ...session, domain: "other.example" }),
    ),
  ).rejects.toThrow("Invalid E2B session");
  await expect(
    e2bRequest("test", create, control, async () => new Response("account-key", { status: 401 })),
  ).rejects.toThrow(/^E2B create failed \(HTTP 401\)$/);
  expect(await control.e2bAccess("test")).toBeUndefined();
});
it("reconnects a paused machine without reinstalling and renews only while active", async () => {
  let lease: E2bLease | undefined = { id: "vm", cpu: 2, memory: 512, until: 0 };
  const calls: Array<string> = [];
  const machine = new E2bMachine({
    load: () => lease,
    save: (l) => {
      lease = l;
    },
    call: async (call) => {
      calls.push(call.action);
      return Response.json({ id: "vm", cpu: 2, memory: 512 });
    },
    daemon: async () => {
      throw new Error("unexpected install");
    },
  });
  vi.useFakeTimers();
  try {
    expect(machine.paused).toBe(true);
    expect(await machine.start()).toBe("resumed");
    expect(machine.allocation("e2b", 3_600_000)).toBeCloseTo(0.1089);
    await machine.setInactivityTimeout();
    vi.setSystemTime(Date.now() + 150_000);
    await machine.setInactivityTimeout();
    expect(machine.running).toBe(true);
    await machine.pause();
    await machine.destroy();
    expect(lease).toBeUndefined();
    expect(calls).toEqual(["connect", "renew", "pause", "remove"]);
  } finally {
    vi.useRealTimers();
  }
});
