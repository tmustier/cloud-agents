import { relayedHere } from "./relayed-here";
import type { JsonObject } from "@earendil-works/pi-durable";
import { formatError, isJsonObject } from "./parse";
import type { RemoteSize } from "./remote-machine";
import { SAILBOX_NO_KEY } from "./sandbox-provider";

export type SailboxCall =
  // The Worker before sizes had CPUs sends just the memory.
  | ({ action: "create"; attempt: string; memoryMib: number } & Partial<RemoteSize>)
  | { action: "connect"; id: string; atLeast?: RemoteSize }
  | { action: "pause" | "remove"; id: string }
  | { action: "process"; id: string; request: Request };

type Authority = {
  sailboxKey(): Promise<string | undefined>;
  sailboxAccess(agentId: string, change?: string | null): Promise<string | undefined>;
};

const api = "https://sailbox-api.sailresearch.com/v1/sailboxes";
const app = "cloud-agents-runtime";

async function read(response: Response, operation: string): Promise<JsonObject> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Sailbox ${operation} failed (HTTP ${response.status})`);
  }
  const info: unknown = await response.json().catch(() => undefined);
  if (!isJsonObject(info)) {
    throw new Error(`Invalid Sailbox ${operation} response`);
  }
  return info;
}

// agent-default (not a user rule): 2026-12-30 — at least 16 GiB of disk.
const limits = ({ cpu, memoryMib, diskGb }: RemoteSize) => ({
  vcpu_count: cpu,
  memory_limit_gib: Math.max(2, Math.ceil(memoryMib / 1024)),
  state_disk_limit_gib: Math.max(16, diskGb),
});

export async function sailboxAppId(key: string, send: typeof fetch = fetch): Promise<string> {
  const response = await send("https://api.sailresearch.com/v1/apps/find", {
    method: "POST",
    redirect: "manual",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: app, mint_if_missing: true }),
  });
  const { id, name } = await read(response, "app lookup");
  if (name !== app || typeof id !== "string" || !/^app_[a-z0-9-]+$/.test(id)) {
    throw new Error("Invalid Sailbox app");
  }
  return id;
}

function processRoute(request: Request): string | undefined {
  const { pathname, searchParams } = new URL(request.url);
  if (
    request.method === "POST" &&
    (pathname === "/exec" || /^\/exec\/[a-f0-9-]+\/cancel$/.test(pathname))
  ) {
    return pathname;
  }
  if (request.method === "GET" && pathname === "/files") {
    const path = searchParams.get("path");
    return path ? `/files?${new URLSearchParams({ path })}` : undefined;
  }
  if (request.method !== "PUT") {
    return undefined;
  }
  if (/^\/exec\/[a-f0-9-]+\/stdin$/.test(pathname)) {
    const offset = searchParams.get("offset");
    const eof = searchParams.get("eof");
    if (offset && /^\d+$/.test(offset) && (eof === "true" || eof === "false")) {
      return `${pathname}?offset=${offset}&eof=${eof}`;
    }
  }
  if (pathname === "/files") {
    const path = searchParams.get("path");
    const mode = searchParams.get("mode");
    if (path && mode && /^\d+$/.test(mode) && Number(mode) <= 511) {
      return `/files?${new URLSearchParams({ path, mode })}`;
    }
  }
  return undefined;
}

async function processRequest(
  url: string,
  request: Request,
  headers: Headers,
  send: typeof fetch,
): Promise<Response> {
  const route = processRoute(request);
  if (!route) {
    return new Response(null, { status: 403 });
  }
  if (request.method === "PUT") {
    headers.set("Content-Type", "application/octet-stream");
  }
  const init = {
    method: request.method,
    headers,
    body: request.body,
    duplex: "half",
    redirect: "manual" as const,
    signal: request.signal,
  };
  const response = await send(url + route, init);
  if (!response.ok) {
    await response.body?.cancel();
    const after = response.headers.get("Retry-After");
    const result = new Response(null, { status: response.status });
    if (route.includes("/stdin?") && after !== null && /^\d+$/.test(after)) {
      result.headers.set("Retry-After", after);
    }
    return result;
  }
  return new Response(relayedHere(response.body), { status: response.status });
}

export async function sailboxRequest(
  agentId: string,
  call: SailboxCall,
  control: Authority,
  send: typeof fetch = fetch,
): Promise<Response> {
  if (
    call.action !== "create" &&
    (!/^sb_[a-z0-9-]+$/.test(call.id) || (await control.sailboxAccess(agentId)) !== call.id)
  ) {
    return new Response(null, { status: call.action === "process" ? 403 : 404 });
  }
  const key = await control.sailboxKey();
  if (!key) {
    throw new Error(SAILBOX_NO_KEY);
  }
  const headers = new Headers({
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  });
  const options = { headers, redirect: "manual" as const };
  const forget = async (status: number) => {
    await control.sailboxAccess(agentId, null);
    return new Response(null, { status });
  };
  let id: string;
  if (call.action === "create") {
    const appId = await sailboxAppId(key, send);
    const createHeaders = new Headers(headers);
    createHeaders.set("Idempotency-Key", call.attempt);
    const response = await send(api, {
      ...options,
      method: "POST",
      headers: createHeaders,
      body: JSON.stringify({
        app_id: appId,
        name: agentId,
        external_id: agentId,
        image: { base: "BASE_IMAGE_DEVBOX" },
        egress_policy: { no_network: true },
        ...limits({ cpu: 2, diskGb: 16, ...call }),
        terminate_after_idle_seconds: 7 * 86_400,
      }),
    });
    const created = await read(response, "create");
    if (
      typeof created.sailbox_id !== "string" ||
      !/^sb_[a-z0-9-]+$/.test(created.sailbox_id) ||
      created.external_id !== agentId ||
      created.status === "failed"
    ) {
      throw new Error("Invalid Sailbox creation");
    }
    id = created.sailbox_id;
  } else {
    id = call.id;
    const url = `${api}/${id}`;
    if (call.action === "process") {
      return processRequest(url, call.request, headers, send);
    }
    if (call.action !== "connect") {
      // Late process requests can wake a sleeping Sailbox. Only an explicit resume can wake a paused one.
      // https://docs.sailresearch.com/sailboxes-lifecycle
      const action = call.action === "pause" ? "pause" : "terminate";
      const response = await send(`${url}/${action}`, { ...options, method: "POST" });
      if (response.status === 404) {
        await response.body?.cancel();
        return forget(404);
      }
      const info = await read(response, action);
      if (info.sailbox_id !== id) {
        throw new Error("Invalid Sailbox ID");
      }
      if (info.status === "terminated") {
        return forget(action === "terminate" ? 204 : 404);
      }
      if (action === "pause" && info.status === "paused") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Sailbox ${action} incomplete`);
    }
  }
  const url = `${api}/${id}`;
  const response = await send(url, options);
  if (response.status === 404) {
    await response.body?.cancel();
    return forget(404);
  }
  const info = await read(response, "lookup");
  if (info.sailbox_id !== id || info.external_id !== agentId || info.app_name !== app) {
    throw new Error("Invalid Sailbox identity");
  }
  if (info.status === "terminated" || info.status === "failed") {
    return forget(404);
  }
  let { memory_mib: memory, vcpu_count: cpu } = info;
  const { egress_policy: policy } = info;
  if (
    !isJsonObject(policy) ||
    !isJsonObject(policy.document) ||
    policy.document.no_network !== true ||
    typeof memory !== "number" ||
    typeof cpu !== "number"
  ) {
    throw new Error("Invalid Sailbox configuration");
  }
  if (info.status === "paused" || info.status === "sleeping") {
    const resumed = await read(
      await send(`${url}/resume`, { ...options, method: "POST" }),
      "resume",
    );
    if (resumed.sailbox_id !== id || resumed.status !== "running") {
      throw new Error("Sailbox resume incomplete");
    }
  } else if (info.status !== "running") {
    throw new Error("Sailbox is not ready");
  }
  if (call.action === "create") {
    await control.sailboxAccess(agentId, id);
  } else if (call.atLeast) {
    // Limits change on the running machine and keep its processes: https://docs.sailresearch.com/sailbox-sdk#set_limits
    try {
      const { cpu: cpus, memoryMib, diskGb } = call.atLeast;
      const init = {
        ...options,
        method: "POST",
        body: JSON.stringify(
          limits({
            cpu: Math.max(cpu, cpus),
            memoryMib: Math.max(memory, memoryMib),
            diskGb: Math.max(diskGb, Number(info.state_disk_size_gib) || 0),
          }),
        ),
      };
      const grown = await read(await send(`${url}/set-limits`, init), "set-limits");
      if (typeof grown.memory_mib === "number" && typeof grown.vcpu_count === "number") {
        memory = grown.memory_mib;
        cpu = grown.vcpu_count;
      }
    } catch (error) {
      // The machine is up as it was, for example when the organisation's CPUs are all in use.
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({ event: "sailbox_not_grown", agentId, error: formatError(error) }),
      );
    }
  }
  return Response.json({ id, cpu, memory });
}

export async function sailboxInputSocket(
  agentId: string,
  id: string,
  exec: string,
  control: Authority,
  send: typeof fetch = fetch,
): Promise<WebSocket | undefined> {
  if (
    !/^sb_[a-z0-9-]+$/.test(id) ||
    !/^[a-f0-9-]+$/.test(exec) ||
    (await control.sailboxAccess(agentId)) !== id
  ) {
    return undefined;
  }
  const key = await control.sailboxKey();
  if (!key) {
    return undefined;
  }
  const protocol = "sail.stdin.v2";
  const response = await send(`${api}/${id}/exec/${exec}/stdin/stream`, {
    headers: {
      Authorization: `Bearer ${key}`,
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": protocol,
    },
    redirect: "manual",
  });
  const socket = response.webSocket;
  if (!socket) {
    await response.body?.cancel();
    return undefined;
  }
  if (response.headers.get("Sec-WebSocket-Protocol") !== protocol) {
    socket.accept();
    socket.close();
    return undefined;
  }
  return socket;
}
