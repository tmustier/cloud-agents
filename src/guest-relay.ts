import { DurableObject } from "cloudflare:workers";
import { e2bExec } from "./e2b-process";
import { sailboxExec } from "./sailbox-process";
import guestProxy from "./guest-proxy.py?raw";
import { guestRelay, KeptGuestNetwork, relayName, spread } from "./guest-network";
import { formatError, parseJsonObject } from "./parse";
import type { GuestAddress } from "./sandbox-machine";
import { GuestBudget } from "./guest-budget";
import type { BrokenRequest } from "./guest-tunnel";
import { inNetworkProof, measured, withoutRelayFix } from "./network-proof";
import { ensureGuestRuntime } from "./remote-skills";

type Scope = { owner: string; agentId: string; allowedDomains?: ReadonlyArray<string> };

// Set by the relay on every request it hands to a helper, over anything the guest sent under this name.
const SCOPE = "x-guest-relay-scope";

function parseScope(text: string): Scope {
  const { owner, agentId, allowedDomains } = parseJsonObject(text);
  if (
    typeof owner !== "string" ||
    typeof agentId !== "string" ||
    (allowedDomains !== undefined && !Array.isArray(allowedDomains))
  ) {
    throw new Error("Invalid guest relay scope");
  }
  if (allowedDomains === undefined) {
    return { owner, agentId };
  }
  const domains = allowedDomains.filter((domain) => typeof domain === "string");
  if (domains.length !== allowedDomains.length) {
    throw new Error("Invalid guest relay scope");
  }
  return { owner, agentId, allowedDomains: domains };
}

const egressProps = ({ owner, agentId, allowedDomains }: Scope) => ({
  owner,
  agentId,
  allowedDomains,
  target: "sandbox",
  routingOff: true,
});

/**
 * One relay per agent, with helpers that make its upstream requests. No credentials or traffic are persisted; Egress
 * signs each upstream request.
 */
export class GuestRelay extends DurableObject<Env> {
  // Each incoming HTTP call refreshes the object's CPU and subrequest allowances, including during an open stream.
  // https://developers.cloudflare.com/durable-objects/platform/limits/#footnotes
  override async fetch(request: Request) {
    const scope = request.headers.get(SCOPE);
    if (scope === null) {
      return new Response(null, { status: 204 });
    }
    const headers = new Headers(request.headers);
    headers.delete(SCOPE);
    return this.ctx.exports
      .Egress({ props: egressProps(parseScope(scope)) })
      .fetch(new Request(request, { headers }));
  }

  readonly #network = new KeptGuestNetwork((key, { ms, stopped, error, exitCode, stderr }) => {
    const { agentId, provider } = parseJsonObject(key);
    // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
    console.log(
      JSON.stringify({
        event: "guest_network_ended",
        agentId,
        provider,
        ms,
        stopped,
        error: error === undefined ? undefined : formatError(error),
        exitCode,
        stderr: stderr || undefined,
      }),
    );
  });

  async open(scope: Scope, { provider, id }: GuestAddress): Promise<Response> {
    this.#check(scope.agentId, provider);
    const { owner, agentId, allowedDomains } = scope;
    const key = JSON.stringify({ agentId, provider, id, owner, allowedDomains });
    if (this.#network.key === key) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(JSON.stringify({ event: "guest_network_kept", agentId, provider }));
    }
    return this.#network.watch(key, () => this.#start(scope, { provider, id }));
  }

  async close(agentId: string, { provider, id }: GuestAddress): Promise<void> {
    this.#check(agentId, provider);
    const kept = this.#network.key;
    if (kept !== undefined && parseJsonObject(kept)["id"] === id) {
      await this.#network.stop(kept);
    }
  }

  #check(agentId: string, provider: string) {
    if (
      !this.ctx.id.equals(this.ctx.exports.GuestRelay.idFromName(relayName(agentId))) ||
      (provider !== "sailbox" && provider !== "e2b")
    ) {
      throw new Error("Invalid guest relay address");
    }
  }

  async #start(scope: Scope, { provider, id }: GuestAddress) {
    const budget = new GuestBudget(async () => {
      const next = await this.ctx.exports.GuestRelay.get(this.ctx.id).fetch(
        "https://relay.internal/renew",
      );
      if (next.status !== 204) {
        throw new Error("Could not renew guest network processing");
      }
    });
    const props = egressProps(scope);
    const egress = this.ctx.exports.Egress({ props });
    const request = (path: string, { signal: _, ...init }: RequestInit) =>
      egress[provider]({
        action: "process",
        id,
        request: new Request(`https://guest.internal${path}`, init),
      });
    const run = provider === "sailbox" ? sailboxExec : e2bExec;
    await ensureGuestRuntime((argv, options) => run(request, argv, options));
    const argv = ["python3", "-I", "-c", guestProxy];
    const options = { cwd: "/", stdin: "pipe" } as const;
    const process =
      provider === "sailbox"
        ? await sailboxExec(request, argv, options, async (exec) => {
            // A Response with a WebSocket cannot be serialized by Workers RPC. Fetch carries the upgrade natively.
            const channel = this.ctx.exports.Egress({
              props: { ...props, sailboxInput: { id, exec } },
            });
            const response = await channel.fetch("https://guest.internal/stdin", {
              headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "sail.stdin.v2" },
            });
            if (!response.webSocket) {
              await response.body?.cancel();
              return undefined;
            }
            return response.webSocket;
          })
        : await e2bExec(request, argv, { ...options, proxyInput: true });
    const viaHelpers = spread((request, helper) => {
      const headers = new Headers(request.headers);
      headers.set(SCOPE, JSON.stringify(scope));
      return guestRelay(this.ctx.exports.GuestRelay, scope.agentId, helper).fetch(
        new Request(request, { headers }),
      );
    });
    const send = withoutRelayFix(scope.agentId)
      ? (request: Request) => egress.fetch(request)
      : viaHelpers;
    const [connected, answer] = inNetworkProof(scope.agentId)
      ? measured(process, send)
      : ([process, send] as const);
    const broken = ({ error, ...request }: BrokenRequest) => {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.log(
        JSON.stringify({
          event: "guest_request_broken",
          agentId: scope.agentId,
          provider,
          ...request,
          error: formatError(error),
        }),
      );
    };
    return [connected, answer, (bytes: number) => budget.consume(bytes), broken] as const;
  }
}
