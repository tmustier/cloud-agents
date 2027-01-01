import { expect, it } from "vite-plus/test";
import { sailboxRequest } from "../src/sailbox-api";
import type { SailboxCall } from "../src/sailbox-api";

const id = "sb_123";
const app = { name: "cloud-agents-runtime", id: "app_1" };
const info = {
  sailbox_id: id,
  app_name: app.name,
  external_id: "agent",
  status: "running",
  vcpu_count: 2,
  memory_mib: 3072,
  egress_policy: { document: { no_network: true } },
  worker_address: "private",
};
const create = { action: "create", attempt: "retry", memoryMib: 2560 } as const;
const url = "https://sailbox-api.sailresearch.com/v1/sailboxes";
function fixture(...answers: Array<Response>) {
  let access: string | undefined;
  const control = {
    sailboxKey: async () => "account-key",
    sailboxAccess: async (agent: string, change?: string | null) => {
      expect(agent).toBe("agent");
      if (change !== undefined) {
        access = change ?? undefined;
      }
      return access;
    },
  };
  const requests: Array<Request> = [];
  const send: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    expect(req.redirect).toBe("manual");
    expect(req.headers.get("Authorization")).toBe("Bearer account-key");
    requests.push(req);
    const answer = answers.shift();
    if (!answer) {
      throw new Error("Unexpected request");
    }
    return answer;
  };
  return {
    control,
    requests,
    call: (call: SailboxCall) => sailboxRequest("agent", call, control, send),
  };
}

it("binds a network-isolated machine, pauses with memory and forgets only after termination", async () => {
  const paused = { ...info, status: "paused" };
  const { requests, call, control } = fixture(
    ...[app, info, info, paused, paused, info, { ...info, status: "terminated" }].map((v) =>
      Response.json(v),
    ),
  );
  const publicInfo = { id, cpu: 2, memory: 3072 };
  expect(await (await call(create)).json()).toEqual(publicInfo);
  expect(await control.sailboxAccess("agent")).toBe(id);
  expect(requests[0]?.url).toBe("https://api.sailresearch.com/v1/apps/find");
  expect(await requests[0]?.json()).toEqual({ name: app.name, mint_if_missing: true });
  expect(requests[1]?.headers.get("Idempotency-Key")).toBe("retry");
  expect(await requests[1]?.json()).toEqual({
    app_id: app.id,
    name: "agent",
    external_id: "agent",
    image: { base: "BASE_IMAGE_DEVBOX" },
    egress_policy: { no_network: true },
    vcpu_count: 2,
    memory_limit_gib: 3,
    state_disk_limit_gib: 16,
    terminate_after_idle_seconds: 604_800,
  });
  expect((await call({ action: "pause", id })).status).toBe(204);
  expect(await (await call({ action: "connect", id })).json()).toEqual(publicInfo);
  expect((await call({ action: "remove", id })).status).toBe(204);
  expect(await control.sailboxAccess("agent")).toBeUndefined();
  expect(requests.slice(1).map((r) => `${r.method} ${r.url}`)).toEqual([
    `POST ${url}`,
    `GET ${url}/${id}`,
    `POST ${url}/${id}/pause`,
    `GET ${url}/${id}`,
    `POST ${url}/${id}/resume`,
    `POST ${url}/${id}/terminate`,
  ]);
});

it("gives a machine its size, raises it in place, and goes on as it was if Sail refuses", async () => {
  const size = { cpu: 4, memoryMib: 8192, diskGb: 20 };
  const larger = { cpu: 8, memoryMib: 16_384, diskGb: 30 };
  const made = { ...info, vcpu_count: 4, memory_mib: 8192, state_disk_size_gib: 20 };
  const { requests, call } = fixture(
    ...[app, made, made].map((v) => Response.json(v)),
    Response.json(made),
    Response.json({ applied: true, vcpu_count: 8, memory_mib: 16_384 }),
    Response.json(made),
    new Response("org_vcpu_limit_exceeded", { status: 429 }),
  );
  expect(await (await call({ ...create, ...size })).json()).toEqual({ id, cpu: 4, memory: 8192 });
  expect(await requests[1]?.json()).toMatchObject({
    vcpu_count: 4,
    memory_limit_gib: 8,
    state_disk_limit_gib: 20,
  });
  const grow = () => call({ action: "connect", id, atLeast: larger });
  expect(await (await grow()).json()).toEqual({ id, cpu: 8, memory: 16_384 });
  expect(requests.at(-1)?.url).toBe(`${url}/${id}/set-limits`);
  expect(await requests.at(-1)?.json()).toEqual({
    vcpu_count: 8,
    memory_limit_gib: 16,
    state_disk_limit_gib: 30,
  });
  expect(await (await grow()).json()).toEqual({ id, cpu: 4, memory: 8192 });
});

it("checks ownership and paths before sending, and only forwards exec and file data", async () => {
  const { control, requests, call } = fixture(
    new Response("stream", { headers: { "Set-Cookie": "private" } }),
    new Response("private", { status: 401 }),
    new Response(),
    new Response(),
  );
  await control.sailboxAccess("agent", id);
  const process = (path: string, method = "POST", target = id) =>
    call({
      action: "process",
      id: target,
      request: new Request(`https://other.example${path}`, {
        method,
        headers: { "X-Sail-Owner-Override-Reason": "no" },
        body: "data",
      }),
    });
  expect((await process("/exec", "POST", "sb_other")).status).toBe(403);
  expect((await call({ action: "remove", id: "sb_other" })).status).toBe(404);
  expect((await process("/listeners")).status).toBe(403);
  expect((await process("/egress-policy", "PUT")).status).toBe(403);
  const response = await process("/exec");
  expect(response.headers.has("Set-Cookie")).toBe(false);
  expect(await response.text()).toBe("stream");
  const error = await process("/exec/abc/cancel");
  expect(error.status).toBe(401);
  expect(await error.text()).toBe("");
  await process("/exec/abc/stdin?offset=12&eof=false", "PUT");
  await process("/files?path=/tmp/data&mode=384&user=other", "PUT");
  expect(requests.map((r) => r.url)).toEqual(
    [
      "/exec",
      "/exec/abc/cancel",
      "/exec/abc/stdin?offset=12&eof=false",
      "/files?path=%2Ftmp%2Fdata&mode=384",
    ].map((path) => `${url}/${id}${path}`),
  );
  for (const request of requests) {
    expect(request.headers.has("X-Sail-Owner-Override-Reason")).toBe(false);
    expect(await request.text()).toBe("data");
  }
});

it("reads a file, and nothing else, with GET", async () => {
  const { control, requests, call } = fixture(new Response("bytes"));
  await control.sailboxAccess("agent", id);
  const get = (path: string) =>
    call({ action: "process", id, request: new Request(`https://other.example${path}`) });
  expect(await (await get("/files?path=/tmp/a b&user=other")).text()).toBe("bytes");
  expect((await get("/files")).status).toBe(403);
  expect((await get("/exec")).status).toBe(403);
  expect((await get("/files/download-url?path=/tmp/a")).status).toBe(403);
  expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
    `GET ${url}/${id}/files?path=%2Ftmp%2Fa+b`,
  ]);
});

it("checks isolation even when external_id found an existing machine and hides provider errors", async () => {
  const { control, call } = fixture(
    Response.json(app),
    Response.json({ ...info, created: false }),
    Response.json({ ...info, egress_policy: { document: {} } }),
    new Response("private", { status: 401 }),
  );
  await expect(call(create)).rejects.toThrow("Invalid Sailbox configuration");
  expect(await control.sailboxAccess("agent")).toBeUndefined();
  await expect(call(create)).rejects.toThrow(/^Sailbox app lookup failed \(HTTP 401\)$/);
});

it("treats retained terminal records as missing machines", async () => {
  const { control, call } = fixture(Response.json({ ...info, status: "terminated" }));
  await control.sailboxAccess("agent", id);
  expect((await call({ action: "connect", id })).status).toBe(404);
  expect(await control.sailboxAccess("agent")).toBeUndefined();
});

it("rejects a wakeable sleep as a pause confirmation and can still resume older sleeping machines", async () => {
  const sleeping = { ...info, status: "sleeping" };
  const { control, call, requests } = fixture(
    Response.json(sleeping),
    Response.json(sleeping),
    Response.json(info),
  );
  await control.sailboxAccess("agent", id);
  await expect(call({ action: "pause", id })).rejects.toThrow("Sailbox pause incomplete");
  expect(await (await call({ action: "connect", id })).json()).toEqual({
    id,
    cpu: 2,
    memory: 3072,
  });
  expect(requests.at(-1)?.url).toBe(`${url}/${id}/resume`);
});
