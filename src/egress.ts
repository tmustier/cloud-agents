import { WorkerEntrypoint, exports } from "cloudflare:workers";
import { controlNameForOwner } from "./auth";
import { connectorById } from "./connectors";
import {
  isDomainAllowed,
  isFromBrowser,
  sanitizeEgressPath,
  wantsCloudflareLogin,
} from "./egress-policy";
import type { EgressLogEntry } from "./egress-policy";
import { CREDENTIAL_HOSTS } from "./sandbox";

export type EgressProps = {
  readonly owner: string;
  readonly agentId?: string;
  readonly target?: string;
  readonly allowedDomains?: ReadonlyArray<string>;
};

const CREDENTIAL_HOST_SET = new Set<string>(CREDENTIAL_HOSTS);

/**
 * Stateless credential-injecting and logging egress proxy for sandboxes (`target: "sandbox"` / `"github"`)
 * and agent MCP clients (`target: <connector>`).
 * Credentials stay in Control and are injected only for HTTPS requests to matching credential hosts or connector origins.
 */
export class Egress extends WorkerEntrypoint<Env, EgressProps> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const target = this.ctx.props.target ?? "sandbox";
    if (target === "sandbox" || target === "github") {
      return this.#handleSandbox(url, request);
    }
    if (url.protocol !== "https:") {
      return new Response("Forbidden", { status: 403 });
    }
    const connector = connectorById(target);
    if (connector === undefined || url.origin !== new URL(connector.url).origin) {
      return new Response("Forbidden", { status: 403 });
    }
    const control = exports.Control.getByName(
      controlNameForOwner(this.ctx.props.owner, this.env.OWNER),
    );
    const token = await control.connectorBearer(this.ctx.props.owner, connector.id);
    if (token === undefined) {
      return new Response(`Connector ${connector.id} is not authenticated`, { status: 401 });
    }
    const retryRequest = connector.auth === "bearer" ? undefined : request.clone();
    const response = await forwardWithBearer(url, request, token);
    if (response.status === 401 && retryRequest !== undefined) {
      await response.body?.cancel();
      const refreshed = await control.refreshConnectorBearer(
        this.ctx.props.owner,
        connector.id,
        token,
      );
      if (refreshed !== undefined) {
        return forwardWithBearer(url, retryRequest, refreshed);
      }
    }
    return response;
  }

  async #handleSandbox(url: URL, request: Request): Promise<Response> {
    const started = Date.now();
    const scheme = url.protocol.replace(/:$/, "");
    const host = url.hostname.toLowerCase();
    const path = sanitizeEgressPath(url);
    const owner = this.ctx.props.owner;
    const agentId = this.ctx.props.agentId ?? "unknown";

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      this.#logEgress({
        owner,
        agentId,
        ts: started,
        method: request.method,
        scheme,
        host,
        path,
        status: 403,
        allowed: false,
        durationMs: Date.now() - started,
      });
      return new Response("Forbidden protocol", { status: 403 });
    }

    if (!isDomainAllowed(host, this.ctx.props.allowedDomains)) {
      this.#logEgress({
        owner,
        agentId,
        ts: started,
        method: request.method,
        scheme,
        host,
        path,
        status: 403,
        allowed: false,
        durationMs: Date.now() - started,
      });
      return new Response(`Blocked by sandbox egress allowlist: ${host}`, { status: 403 });
    }

    const forwarded = new Request(url, request);
    let credential: string | undefined;
    // Only inject GitHub credentials over HTTPS to the exact allowed GitHub hosts.
    if (
      url.protocol === "https:" &&
      CREDENTIAL_HOST_SET.has(host) &&
      !isFromBrowser(request.headers)
    ) {
      const token = await exports.Control.getByName(
        controlNameForOwner(owner, this.env.OWNER),
      ).secret(owner, "github");
      if (token !== undefined) {
        credential = "github";
        forwarded.headers.set(
          "authorization",
          host === "github.com" ? `Basic ${btoa(`x-access-token:${token}`)}` : `Bearer ${token}`,
        );
      }
    }

    if (wantsCloudflareLogin(request)) {
      const token = await exports.Control.getByName(
        controlNameForOwner(owner, this.env.OWNER),
      ).secret(owner, "cloudflare-deploy");
      if (token !== undefined) {
        credential = "cloudflare-deploy";
        forwarded.headers.set("authorization", `Bearer ${token}`);
      }
    }

    try {
      // Redirects return to the sandbox so credentials never leak and every redirect hop is re-checked and logged.
      const response = await fetch(forwarded, { redirect: "manual" });
      const entry: EgressLogEntry = {
        owner,
        agentId,
        ts: started,
        method: request.method,
        scheme,
        host,
        path,
        status: response.status,
        allowed: true,
        durationMs: Date.now() - started,
      };
      if (credential !== undefined) {
        entry.credential = credential;
      }
      this.#logEgress(entry);
      return response;
    } catch {
      const entry: EgressLogEntry = {
        owner,
        agentId,
        ts: started,
        method: request.method,
        scheme,
        host,
        path,
        status: 502,
        allowed: true,
        durationMs: Date.now() - started,
      };
      if (credential !== undefined) {
        entry.credential = credential;
      }
      this.#logEgress(entry);
      return new Response(`Upstream request failed: ${host}`, { status: 502 });
    }
  }

  #logEgress(entry: EgressLogEntry): void {
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(JSON.stringify({ event: "sandbox_egress", ...entry }));
    this.ctx.waitUntil(
      exports.Control.getByName(controlNameForOwner(entry.owner, this.env.OWNER))
        .recordEgress(entry)
        .catch(() => {}),
    );
  }
}

function forwardWithBearer(url: URL, request: Request, token: string): Promise<Response> {
  const forwarded = new Request(url, request);
  forwarded.headers.set("authorization", `Bearer ${token}`);
  // Redirects return to the caller so the credential never follows one to another host.
  return fetch(forwarded, { redirect: "manual" });
}
