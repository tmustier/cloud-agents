import { relayedHere } from "./relayed-here";
import type { JsonObject } from "@earendil-works/pi-durable";
import { lookupE2bTemplate } from "./e2b-templates";
import { parseJsonObject } from "./parse";
import { E2B_NO_KEY } from "./sandbox-provider";

export type E2bAccess = { id: string; domain: string; token: string };
export type E2bCall =
  | { action: "create"; memoryMib: number; timeout: number; attempt: string }
  | { action: "connect" | "renew"; id: string; timeout: number }
  | { action: "pause" | "remove"; id: string }
  | { action: "process"; id: string; request: Request };

type Authority = {
  ensureE2bTemplate(memoryMib: number): Promise<void>;
  e2bKey(): Promise<string | undefined>;
  e2bAccess(agentId: string, change?: E2bAccess | null): Promise<E2bAccess | undefined>;
};

// E2B silently clamps a successful timeout or running connect to the team's continuous runtime limit.
// https://github.com/e2b-dev/infra/blob/main/packages/api/internal/orchestrator/keep_alive.go
async function expiry(id: string, headers: Headers, send: typeof fetch): Promise<number> {
  const response = await send(`https://api.e2b.dev/sandboxes/${id}`, {
    headers,
    redirect: "manual",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`E2B sandbox details failed (HTTP ${response.status})`);
  }
  const { sandboxID, endAt, state } = parseJsonObject(await response.text());
  const until = typeof endAt === "string" ? Date.parse(endAt) : Number.NaN;
  if (sandboxID !== id || !Number.isFinite(until)) {
    throw new Error("Invalid E2B sandbox expiry");
  }
  return state === "running" ? until : 0;
}

// agent-default (not a user rule): 2026-12-31 — the proxy's relay runs far from Control, and asked it before every burst.
const INPUT_ACCESS_MS = 30_000;
const inputAccess = new Map<string, { until: number; access: E2bAccess }>();

/** The key of the agent's machine, kept for a while only to send more input to a process that runs already. */
async function machineAccess(agentId: string, id: string, isInput: boolean, control: Authority) {
  const kept = inputAccess.get(agentId);
  if (isInput && kept?.access.id === id && kept.until > Date.now()) {
    return kept.access;
  }
  const access = await control.e2bAccess(agentId);
  inputAccess.delete(agentId);
  for (const [agent, { until }] of inputAccess) {
    if (until > Date.now()) {
      break;
    }
    inputAccess.delete(agent);
  }
  if (isInput && access?.id === id) {
    inputAccess.set(agentId, { until: Date.now() + INPUT_ACCESS_MS, access });
  }
  return access;
}

/** What envd may be asked for, or undefined. */
function envdRoute(url: string): string | undefined {
  const { pathname, searchParams } = new URL(url);
  if (/^\/process\.Process\/(Start|SendInput|StreamInput|CloseStdin|SendSignal)$/.test(pathname)) {
    return pathname;
  }
  const path = searchParams.get("path");
  return pathname === "/files" && path
    ? `/files?${new URLSearchParams({ path, username: "root" })}`
    : undefined;
}

/** Only Egress sees the account key and the token envd requires on each process stream. */
export async function e2bRequest(
  agentId: string,
  call: E2bCall,
  control: Authority,
  send: typeof fetch = fetch,
): Promise<Response> {
  if (call.action === "process") {
    const path = envdRoute(call.request.url);
    const isInput = path !== undefined && /\/(StreamInput|SendInput)$/.test(path);
    const access = await machineAccess(agentId, call.id, isInput, control);
    if (path === undefined || !access || access.id !== call.id) {
      return new Response("No E2B process session", { status: 403 });
    }
    const headers = new Headers(call.request.headers);
    headers.set("X-Access-Token", access.token);
    const init = {
      method: "POST",
      headers,
      body: /^\/files|\/StreamInput$/.test(path)
        ? call.request.body
        : await call.request.arrayBuffer(),
      duplex: "half",
      redirect: "manual" as const,
      signal: call.request.signal,
    };
    const response = await send(`https://49983-${access.id}.${access.domain}${path}`, init);
    if (!response.ok) {
      inputAccess.delete(agentId);
      await response.body?.cancel();
      return new Response("E2B process request failed", { status: response.status });
    }
    return new Response(relayedHere(response.body), { status: response.status });
  }
  const key = await control.e2bKey();
  if (!key) {
    throw new Error(E2B_NO_KEY);
  }
  const headers = new Headers({ "X-API-Key": key, "content-type": "application/json" });
  let path: string;
  let body: JsonObject | undefined;
  if (call.action === "create") {
    // Fixed-size E2B teams cannot override memoryMB on a sandbox. A bare alias can resolve a public template.
    let template = await lookupE2bTemplate(key, call.memoryMib, send);
    if (template.status !== "ready") {
      await control.ensureE2bTemplate(call.memoryMib);
      template = await lookupE2bTemplate(key, call.memoryMib, send);
      if (template.status !== "ready") {
        throw new Error("E2B template not ready after build");
      }
    }
    headers.set("Idempotency-Key", call.attempt);
    path = "/v2/sandboxes";
    body = {
      templateID: template.id,
      timeout: call.timeout,
      allow_internet_access: false,
      network: { allowPublicTraffic: false, exposeLocalhostPorts: false },
      autoPause: true,
      autoPauseMemory: true,
      // agent-default (not a user rule): 2026-12-30 — expire abandoned pauses after a week. R2 still has the workspace.
      pausedRetentionSeconds: 7 * 86_400,
    };
  } else {
    if (!/^[a-z0-9-]+$/.test(call.id)) {
      throw new Error("Invalid E2B machine ID");
    }
    path = `/sandboxes/${call.id}`;
    switch (call.action) {
      case "connect":
        path = `/v2${path}/connect`;
        body = { timeout: call.timeout };
        break;
      case "renew":
        path += "/timeout";
        body = { timeout: call.timeout };
        break;
      case "pause":
        path += "/pause";
        body = { memory: true };
        break;
      case "remove":
        break;
    }
  }
  const response = await send(`https://api.e2b.dev${path}`, {
    method: body ? "POST" : "DELETE",
    headers,
    body: JSON.stringify(body),
    redirect: "manual",
  });
  if (!response.ok && !(call.action === "pause" && response.status === 409)) {
    await response.body?.cancel();
    // E2B also answers 404 to a renewal of a paused machine; only connect can tell whether it is gone.
    // https://github.com/e2b-dev/infra/blob/main/packages/api/internal/orchestrator/keep_alive.go
    if (call.action === "renew" && (response.status === 404 || response.status === 409)) {
      await control.e2bAccess(agentId, null);
      return new Response(null, { status: 409 });
    }
    if (response.status === 404 && call.action !== "create") {
      await control.e2bAccess(agentId, null);
      return new Response(null, { status: 404 });
    }
    throw new Error(`E2B ${call.action} failed (HTTP ${response.status})`);
  }
  if (call.action === "create" || call.action === "connect") {
    const info = parseJsonObject(await response.text());
    const { sandboxID: id, envdAccessToken: token, cpuCount: cpu, memoryMB: memory } = info;
    const domain = info.domain ?? "e2b.app";
    if (
      typeof id !== "string" ||
      !/^[a-z0-9-]+$/.test(id) ||
      (call.action === "connect" && call.id !== id) ||
      typeof cpu !== "number" ||
      typeof memory !== "number" ||
      typeof token !== "string" ||
      !token ||
      (domain !== "e2b.app" && domain !== "e2b.dev")
    ) {
      throw new Error("Invalid E2B session");
    }
    const until =
      call.action === "connect" && response.status === 200
        ? await expiry(id, headers, send)
        : undefined;
    await control.e2bAccess(agentId, { id, token, domain });
    return Response.json({ id, cpu, memory, until });
  }
  await response.body?.cancel();
  if (call.action === "renew") {
    return Response.json({ until: await expiry(call.id, headers, send) });
  }
  await control.e2bAccess(agentId, null);
  return new Response(null, { status: 204 });
}

// https://e2b.dev/pricing
export function e2bHourly({ cpu, memory }: { cpu: number; memory: number }) {
  return cpu * 0.0504 + (memory / 1024) * 0.0162;
}
