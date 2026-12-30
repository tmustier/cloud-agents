import { expect, it, vi } from "vite-plus/test";
import { e2bRequest } from "../src/e2b-api";
import type { E2bAccess } from "../src/e2b-api";
import { E2bMachine } from "../src/e2b-machine";
import type { E2bLease } from "../src/e2b-machine";

function authority() {
  let login: E2bAccess | undefined;
  return {
    e2bKey: async () => "account-key",
    ensureE2bTemplate: vi.fn(async () => {}),
    e2bAccess: async (_agent: string, change?: E2bAccess | null) => {
      if (change !== undefined) {
        login = change ?? undefined;
      }
      return login;
    },
  };
}
const create = { action: "create", attempt: "one", memoryMib: 2048, timeout: 300 } as const;
const template = {
  public: false,
  templateID: "private2048",
  defaultBuild: { status: "ready", cpuCount: 2, memoryMB: 2048 },
};
const session = { sandboxID: "vm", envdAccessToken: "private", cpuCount: 2, memoryMB: 2048 };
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
    const request = new Request(input, init);
    if (request.method === "GET") {
      expect(request.url).toBe("https://api.e2b.dev/v2/templates/cloud-agents-2cpu-2048-v2");
      expect(request.headers.get("x-api-key")).toBe("account-key");
      return Response.json(template);
    }
    sent.push(request);
    return sent.length === 1 ? Response.json(session) : new Response(null, { status: 204 });
  };
  const start = await e2bRequest("test", create, control, send);
  expect(await start.json()).toEqual({ id: "vm", cpu: 2, memory: 2048 });
  expect(sent[0]?.headers.get("x-api-key")).toBe("account-key");
  expect(sent[0]?.headers.has("x-access-token")).toBe(false);
  expect(await sent[0]?.json()).toMatchObject({
    templateID: "private2048",
    allow_internet_access: false,
    network: { allowPublicTraffic: false, exposeLocalhostPorts: false },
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
    e2bRequest("test", create, control, async (_, init) =>
      Response.json(init?.method === "POST" ? { ...session, domain: "other.example" } : template),
    ),
  ).rejects.toThrow("Invalid E2B session");
  await expect(
    e2bRequest("test", create, control, async () => new Response("account-key", { status: 401 })),
  ).rejects.toThrow(/^E2B template lookup failed \(HTTP 401\)$/);
  await expect(
    e2bRequest("test", create, control, async () => new Response(null, { status: 404 })),
  ).rejects.toThrow("E2B template not ready after build");
  await expect(
    e2bRequest("test", create, control, async (_, init) =>
      init?.method === "POST"
        ? new Response("account-key", { status: 401 })
        : Response.json(template),
    ),
  ).rejects.toThrow(/^E2B create failed \(HTTP 401\)$/);
  expect(await control.e2bAccess("test")).toBeUndefined();
});
it("reconnects a paused machine without reinstalling and renews only while active", async () => {
  let lease: E2bLease | undefined = { id: "vm", cpu: 2, memory: 2048, until: 0 };
  const calls: Array<string> = [];
  const machine = new E2bMachine({
    load: () => lease,
    save: (l) => {
      lease = l;
    },
    call: async (call) => {
      calls.push(call.action);
      return Response.json({ id: "vm", cpu: 2, memory: 2048 });
    },
    daemon: async () => {
      throw new Error("unexpected install");
    },
  });
  vi.useFakeTimers();
  try {
    expect(machine.paused).toBe(true);
    expect(await machine.start()).toBe("resumed");
    expect(machine.lastStart).toEqual({ from: "memory", machineId: "vm" });
    expect(machine.allocation("e2b", 3_600_000)).toBeCloseTo(0.1332);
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

it.each([
  { ...template, public: true },
  { ...template, defaultBuild: { ...template.defaultBuild, memoryMB: 512 } },
])("rejects untrusted or undersized templates before creating a machine", async (info) => {
  const send = vi.fn(async () => Response.json(info));
  await expect(e2bRequest("test", create, authority(), send)).rejects.toThrow("private, ready");
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([
  [2048, 0.1332],
  [3072, 0.1494],
  [4096, 0.1656],
  [6144, 0.198],
])("charges actual allocated %i MiB at E2B rates", (memory, price) => {
  const machine = new E2bMachine({
    load: () => ({ id: "vm", cpu: 2, memory, until: 0 }),
    save: () => {},
    call: async () => new Response(),
    daemon: async () => new Response(),
  });
  expect(machine.allocation("e2b", 3_600_000)).toBeCloseTo(price, 6);
});

it("attributes a failed install to its replacement VM after cleanup, not the expired lease", async () => {
  const machine = new E2bMachine({
    load: () => ({ id: "expired", cpu: 2, memory: 2048, until: 0 }),
    save: () => {},
    call: async (call) =>
      call.action === "connect"
        ? new Response(null, { status: 404 })
        : Response.json({ id: "new", cpu: 2, memory: 2048 }),
    daemon: async () => {
      throw new Error("missing daemon");
    },
  });
  await expect(machine.start()).rejects.toThrow("missing daemon");
  expect(machine.running).toBe(false);
  expect(machine.lastStart).toEqual({ from: "image", machineId: "new" });
});

it("points npm at the same proxy and CA as git even on E2B images where npm ignores HTTPS_PROXY", () => {
  const machine = new E2bMachine({
    proxy: true,
    load: () => undefined,
    save: () => {},
    call: async () => new Response(),
    daemon: async () => new Response(),
  });
  expect(machine.shellEnv).toMatchObject({
    NPM_CONFIG_PROXY: "http://127.0.0.1:18443",
    NPM_CONFIG_HTTPS_PROXY: "http://127.0.0.1:18443",
    NPM_CONFIG_CAFILE: "/etc/cloudflare/certs/cloudflare-containers-ca.crt",
  });
});
