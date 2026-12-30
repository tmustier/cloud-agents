import { DurableObject } from "cloudflare:workers";
import { e2bExec } from "./e2b-process";
import { sailboxExec } from "./sailbox-process";
import guestProxy from "./guest-proxy.py?raw";
import { serveGuestNetwork } from "./guest-network";
import type { GuestAddress } from "./sandbox-machine";
import { GuestBudget } from "./guest-budget";
import { ensureGuestRuntime } from "./remote-skills";

type Scope = { owner: string; agentId: string; allowedDomains?: ReadonlyArray<string> };

/** One relay per agent. No credentials or traffic are persisted; Egress signs each upstream request. */
export class GuestRelay extends DurableObject<Env> {
  // Each incoming HTTP call refreshes the object's CPU and subrequest allowances, including during an open stream.
  // https://developers.cloudflare.com/durable-objects/platform/limits/#footnotes
  override async fetch() {
    return new Response(null, { status: 204 });
  }

  async open(scope: Scope, { provider, id }: GuestAddress): Promise<Response> {
    if (
      !this.ctx.id.equals(this.ctx.exports.GuestRelay.idFromName(scope.agentId)) ||
      (provider !== "sailbox" && provider !== "e2b")
    ) {
      throw new Error("Invalid guest relay address");
    }
    const budget = new GuestBudget(async () => {
      const next = await this.ctx.exports.GuestRelay.get(this.ctx.id).fetch(
        "https://relay.internal/renew",
      );
      if (next.status !== 204) {
        throw new Error("Could not renew guest network processing");
      }
    });
    const props = {
      owner: scope.owner,
      agentId: scope.agentId,
      allowedDomains: scope.allowedDomains,
      target: "sandbox",
      routingOff: true,
    };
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
    const options = { cwd: "/", stdin: "pipe", stderr: "ignore" } as const;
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
    return serveGuestNetwork(
      process,
      (request) => egress.fetch(request),
      (bytes) => budget.consume(bytes),
    );
  }
}
