import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject, parseJsonObject } from "./parse";
import { E2B_NO_KEY } from "./sandbox-provider";

export type E2bAccess = { id: string; domain: string; token: string };
export type E2bCall =
  | { action: "create"; memoryMib: number; timeout: number; attempt: string }
  | { action: "connect" | "renew"; id: string; timeout: number }
  | { action: "pause" | "remove"; id: string }
  | { action: "process"; id: string; request: Request };

type Authority = {
  e2bKey(): Promise<string | undefined>;
  e2bAccess(agentId: string, change?: E2bAccess | null): Promise<E2bAccess | undefined>;
};

/** Only Egress sees the account key and the token envd requires on each process stream. */
export async function e2bRequest(
  agentId: string,
  call: E2bCall,
  control: Authority,
  send: typeof fetch = fetch,
): Promise<Response> {
  if (call.action === "process") {
    const access = await control.e2bAccess(agentId);
    const path = new URL(call.request.url).pathname;
    if (
      !access ||
      access.id !== call.id ||
      !/^\/process\.Process\/(Start|SendInput|StreamInput|CloseStdin|SendSignal)$/.test(path)
    ) {
      return new Response("No E2B process session", { status: 403 });
    }
    const headers = new Headers(call.request.headers);
    headers.set("X-Access-Token", access.token);
    const init = {
      method: "POST",
      headers,
      body: path.endsWith("/StreamInput") ? call.request.body : await call.request.arrayBuffer(),
      duplex: "half",
      redirect: "manual" as const,
      signal: call.request.signal,
    };
    const response = await send(`https://49983-${access.id}.${access.domain}${path}`, init);
    if (!response.ok) {
      await response.body?.cancel();
      return new Response("E2B process request failed", { status: response.status });
    }
    return new Response(response.body, { status: response.status });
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
    const alias = `cloud-agents-2cpu-${call.memoryMib}-v1`;
    const setup = "Run node scripts/e2b-templates.mjs with E2B_API_KEY set for this account.";
    const template = await send(`https://api.e2b.dev/v2/templates/${alias}`, {
      headers,
      redirect: "manual",
    });
    if (!template.ok) {
      await template.body?.cancel();
      if (template.status === 404) {
        throw new Error(`Missing E2B template ${alias}. ${setup}`);
      }
      throw new Error(`E2B template lookup failed (HTTP ${template.status})`);
    }
    const info = parseJsonObject(await template.text());
    const build = info.defaultBuild;
    if (
      info.public !== false ||
      typeof info.templateID !== "string" ||
      !/^[a-z0-9-]+$/.test(info.templateID) ||
      !isJsonObject(build) ||
      build.status !== "ready" ||
      build.cpuCount !== 2 ||
      build.memoryMB !== call.memoryMib
    ) {
      throw new Error(
        `Expected a private, ready E2B template ${alias} with 2 vCPUs and ${call.memoryMib} MiB. ${setup}`,
      );
    }
    headers.set("Idempotency-Key", call.attempt);
    path = "/v2/sandboxes";
    body = {
      templateID: info.templateID,
      timeout: call.timeout,
      allow_internet_access: false,
      network: { allowPublicTraffic: false },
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
    await control.e2bAccess(agentId, { id, token, domain });
    return Response.json({ id, cpu, memory });
  }
  await response.body?.cancel();
  if (call.action !== "renew") {
    await control.e2bAccess(agentId, null);
  }
  return new Response(null, { status: 204 });
}

// https://e2b.dev/pricing
export function e2bHourly({ cpu, memory }: { cpu: number; memory: number }) {
  return cpu * 0.0504 + (memory / 1024) * 0.0162;
}
