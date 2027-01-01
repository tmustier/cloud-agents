import browser from "./browser-parts.json";
import { sailboxInputSocket, sailboxRequest } from "./sailbox-api";
import type { SailboxCall } from "./sailbox-api";
import { guestRelay } from "./guest-network";
import type { GuestAddress } from "./sandbox-machine";
import { e2bRequest } from "./e2b-api";
import { relayedHere } from "./relayed-here";
import type { E2bCall } from "./e2b-api";
import { connect } from "cloudflare:sockets";
import { WorkerEntrypoint, exports } from "cloudflare:workers";
import { choiceRequest } from "./choices/route";
import { controlNameForOwner } from "./auth";
import { missingMethod } from "./session-queries";
import { cloudflareRequest, deployedTestCopy } from "./cloudflare-deploy";
import { notSignedIn } from "./connection-problems";
import { connectorById } from "./connectors";
import type { Connector } from "./connectors";
import { isGmail } from "./connector-policy";
import {
  attachmentAddress,
  fileBytes,
  filesIn,
  googleProblem,
  messageAddress,
} from "./gmail-attachments";
import type { MailFiles } from "./gmail-attachments";
import {
  buildsRequestAllowed,
  connectEntry,
  sandboxDomainAllowed,
  isCloudflareBuildsPath,
  isFromBrowser,
  isGitHubGraphQLRequest,
  isGitHubGraphQLWriteBlocked,
  isGitHubWriteToRepo,
  matchDomainPattern,
  sanitizeEgressPath,
  hasCloudflarePlaceholder,
  leavesUntouched,
} from "./egress-policy";
import type { EgressLogEntry } from "./egress-policy";
import { formatError, parseJsonObject, tryParseJsonObject } from "./parse";
import { mergedIn, pushesIn } from "./pushes";
import type { Merge, Push } from "./pushes";
import { parseKept } from "./keep-secret";
import { sendDraft } from "./gmail-sender";
import type { DraftToSend, OwnSend } from "./gmail-sender";
import type { ApprovedCall } from "./approvals";
import { selectTunnel } from "./runner-network";
import { logEgress } from "./egress-log";
import { connectDestination, runnerDoName } from "./runner-protocol";
import type { NetworkRoute } from "./runner-protocol";
import { projectImageKey } from "./project-image";
import { CREDENTIAL_HOSTS, ENVIRONMENT_HOST, KB_OBJECT, NETWORK_CHECK_PATH } from "./sandbox";
import { webSocketTunnel } from "./worker-tunnel";
import {
  memoryKey,
  MEMORY_PATH,
  MOST_SIGN_IN_CHARS,
  SIGN_IN_HEADER,
  SIGN_IN_PATH,
} from "./antigravity/sign-in";
import { enrichPlaceWithGooglePlaces, fetchPagePreviewImage, fetchPublicImage } from "./map-media";
import type { MirroredImage, PlaceEnrichQuery, PlaceEnrichResult } from "./map-media";
import { decodeClaudeArtifactRpcCall, runClaudeArtifact } from "./claude-artifacts";
import type { ClaudeArtifactRpcCall } from "./claude-artifacts";
import { runRadiusArtifact } from "./radius-artifacts";
import type { RadiusArtifactCall } from "./radius-artifacts";

export type ArtifactRpcResult =
  | {
      ok: true;
      dataJson: string;
      file?: { path: string; contentType: string; bytes: Uint8Array };
    }
  | { ok: false; error: string };

export type EgressProps = {
  readonly owner: string;
  readonly agentId?: string;
  readonly sailboxInput?: { id: string; exec: string };
  readonly routingOff?: boolean;
  readonly tunnelViaAgent?: boolean;
  readonly target?: string;
  readonly allowedDomains?: ReadonlyArray<string>;
};

const CREDENTIAL_HOST_SET = new Set<string>(CREDENTIAL_HOSTS);

// agent-default (not a user rule): 2026-12-26 — how long an agent's requests may miss a host that was just given a secret.
const SECRET_HOSTS_MS = 5000;
const secretHostsOf = new Map<string, { until: number; hosts: ReadonlyArray<string> }>();

/**
 * Stateless credential-injecting and logging egress proxy for sandboxes (`target: "sandbox"` / `"github"`)
 * and agent MCP clients (`target: <connector>`).
 * Credentials stay in Control and are injected only for HTTPS requests to matching credential hosts or connector origins.
 */
/** Cloudflare's GraphQL analytics, which every agent may read with the owner's read-only key. */
const CLOUDFLARE_ANALYTICS_PATH = "/client/v4/graphql";

export class Egress extends WorkerEntrypoint<Env, EgressProps> {
  async e2b(call: E2bCall): Promise<Response> {
    const agent = this.ctx.props.agentId;
    if (!agent) {
      throw new Error("No agent for the E2B sandbox");
    }
    return e2bRequest(agent, call, this.#control());
  }

  async sailbox(call: SailboxCall): Promise<Response> {
    const agent = this.ctx.props.agentId;
    if (!agent) {
      throw new Error("No agent for the Sailbox sandbox");
    }
    return sailboxRequest(agent, call, this.#control());
  }

  async guestTunnel(address: GuestAddress): Promise<Response> {
    const { agentId, owner, allowedDomains } = this.ctx.props;
    if (!agentId || this.ctx.props.target !== "sandbox" || !this.ctx.props.routingOff) {
      throw new Error("Invalid guest network context");
    }
    const relay = await guestRelay(exports.GuestRelay, agentId).open(
      { owner, agentId, allowedDomains },
      address,
    );
    return new Response(relayedHere(relay.body), { status: relay.status });
  }

  async guestTunnelClose(address: GuestAddress): Promise<void> {
    const { agentId } = this.ctx.props;
    if (!agentId || this.ctx.props.target !== "sandbox") {
      throw new Error("Invalid guest network context");
    }
    await guestRelay(exports.GuestRelay, agentId).close(agentId, address);
  }

  override async fetch(request: Request): Promise<Response> {
    const { sailboxInput, agentId } = this.ctx.props;
    if (sailboxInput) {
      const socket =
        agentId &&
        (await sailboxInputSocket(agentId, sailboxInput.id, sailboxInput.exec, this.#control()));
      return socket
        ? new Response(null, {
            status: 101,
            webSocket: socket,
            headers: { "Sec-WebSocket-Protocol": "sail.stdin.v2" },
          })
        : new Response(null, { status: 503 });
    }
    const url = new URL(request.url);
    const target = this.ctx.props.target ?? "sandbox";
    if (
      target === "sandbox" &&
      url.href === "http://192.0.2.1/browser-connect" &&
      request.headers.get("upgrade")?.toLowerCase() === "websocket" &&
      this.ctx.props.agentId
    ) {
      return this.#browserConnect(
        request.headers.get("x-browser-connect") ?? "",
        this.ctx.props.agentId,
      );
    }
    if (target === "sandbox" || target === "github") {
      return this.#handleSandbox(url, request);
    }
    if (url.protocol !== "https:") {
      return new Response("Forbidden", { status: 403 });
    }
    const control = exports.Control.getByName(
      controlNameForOwner(this.ctx.props.owner, this.env.OWNER),
    );
    const connector = connectorById(target) ?? (await control.connector(target));
    if (connector === undefined || url.origin !== new URL(connector.url).origin) {
      return new Response("Forbidden", { status: 403 });
    }
    return this.#signedIn(connector, url, request);
  }

  /** Sends a request with a connection's sign-in, renewed when it is refused. */
  async #signedIn(connector: Connector, url: URL, request: Request): Promise<Response> {
    const control = this.#control();
    const token = await control.connectorBearer(this.ctx.props.owner, connector.id);
    if (token === undefined) {
      return new Response(notSignedIn(connector.id), { status: 401 });
    }
    const retryRequest = connector.auth === "bearer" ? undefined : request.clone();
    const response = await forwardWithBearer(url, request, token);
    if (response.status === 401 && retryRequest !== undefined) {
      const refreshed = await control.refreshConnectorBearer(
        this.ctx.props.owner,
        connector.id,
        token,
      );
      if (refreshed !== undefined) {
        await response.body?.cancel();
        return forwardWithBearer(url, retryRequest, refreshed);
      }
      await response.body?.cancel();
      return new Response(notSignedIn(connector.id), { status: 401 });
    }
    return response;
  }

  async #forwarding(agentId: string): Promise<{ route: NetworkRoute; runners: Array<string> }> {
    if (this.ctx.props.routingOff !== false) {
      return { route: "off", runners: [] };
    }
    return exports.Control.getByName(
      controlNameForOwner(this.ctx.props.owner, this.env.OWNER),
    ).forwarding(agentId);
  }

  async #suggestRoute(agentId: string): Promise<void> {
    const { owner } = this.ctx.props;
    const { route, runners } = await exports.Control.getByName(
      controlNameForOwner(owner, this.env.OWNER),
    ).network(agentId);
    if (route === "off") {
      for (const id of runners) {
        if (await exports.Runner.getByName(runnerDoName(owner, id)).sharesNetwork()) {
          await exports.Agent.getByName(agentId).webBlocked();
          return;
        }
      }
    }
  }

  async #browserConnect(authority: string, agentId: string): Promise<Response> {
    const ts = Date.now();
    const { owner, allowedDomains } = this.ctx.props;
    const destination = connectDestination(authority);
    if (!destination) {
      return new Response(null, { status: 400 });
    }
    const { host, port } = destination;
    const answer = (status: number | "direct") => {
      if (status !== "direct") {
        this.#logEgress(connectEntry(owner, agentId, host, port, ts, status, 0));
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.send(status === "direct" ? status : JSON.stringify({ status }));
      server.close(1000);
      return new Response(null, { status: 101, webSocket: client });
    };
    if (!sandboxDomainAllowed(host, allowedDomains, this.env)) {
      return answer(403);
    }
    const { route, runners } = await this.#forwarding(agentId);
    const runner = await selectTunnel(route, runners, port, (id) =>
      exports.Runner.getByName(runnerDoName(owner, id)),
    );
    if (runner === "direct" && leavesUntouched(host, port)) {
      // Container outbound Egress runs in the container's colo, which can spill outside the Agent DO's region (e.g. FRA).
      if (this.ctx.props.tunnelViaAgent === true) {
        try {
          const response = await exports.Agent.getByName(agentId).fetch(
            "https://agent.internal/antigravity-tunnel",
            {
              headers: {
                upgrade: "websocket",
                "x-owner": owner,
                "x-agent-id": agentId,
                "x-host": host,
                "x-port": String(port),
              },
            },
          );
          return response.webSocket ? response : answer(503);
        } catch {
          return answer(503);
        }
      }
      return webSocketTunnel(
        connect({ hostname: host, port }),
        (status, bytes) =>
          this.#logEgress(connectEntry(owner, agentId, host, port, ts, status, bytes)),
        (closed) => this.ctx.waitUntil(closed),
      );
    }
    if (runner === "direct" || typeof runner === "number") {
      return answer(runner);
    }
    const response = await runner.fetch("https://runner.internal/browser", {
      headers: {
        upgrade: "websocket",
        "x-agent-id": agentId,
        "x-host": host,
        "x-port": String(port),
      },
    });
    return response.webSocket ? response : answer(503);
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

    if (host === ENVIRONMENT_HOST) {
      return this.#environment(url, request, agentId);
    }

    if (!sandboxDomainAllowed(host, this.ctx.props.allowedDomains, this.env)) {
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

    let forwarded = new Request(url, request);
    let credential: string | undefined;
    let deletedCopy: string | undefined;
    try {
      if (hasCloudflarePlaceholder(request)) {
        const token = await this.#control().secret(owner, "cloudflare-deploy");
        const checked = await cloudflareRequest(forwarded, this.env.ACCOUNT_ID, token, {
          agentId,
          testCopyOwner: (worker) =>
            this.#control()
              .testCopyOwner(worker)
              .catch((error: unknown) => {
                if (missingMethod(error, "testCopyOwner")) {
                  return undefined;
                }
                throw error;
              }),
          deletes: (worker) => {
            deletedCopy = worker;
          },
          ...(typeof this.env.VISITS_D1_ID === "string" &&
            this.env.VISITS_D1_ID !== "" && {
              protectedD1Ids: new Set([this.env.VISITS_D1_ID.toLowerCase()]),
            }),
          allowProtectedLogs: async () => {
            const protectedRepos = this.#protectedRepos();
            if (protectedRepos.length === 0) {
              return false;
            }
            const agentRepo = await this.#agentRepo(agentId);
            return (
              agentRepo !== undefined &&
              protectedRepos.some((repo) => repo.toLowerCase() === agentRepo.toLowerCase())
            );
          },
        });
        if ("status" in checked) {
          this.#logEgress({
            owner,
            agentId,
            ts: started,
            method: request.method,
            scheme,
            host,
            path,
            status: checked.status,
            allowed: false,
            durationMs: Date.now() - started,
          });
          return checked;
        }
        credential = "cloudflare-deploy";
        forwarded = checked;
      }

      // Another port may be another service, so only the usual one gets credentials.
      const needsCredentials =
        credential === undefined &&
        url.protocol === "https:" &&
        url.port === "" &&
        !isFromBrowser(request.headers);
      const [added, { route, runners }] = await Promise.all([
        needsCredentials
          ? this.#addCredentials(request, forwarded.headers, agentId)
          : Promise.resolve(undefined),
        this.#forwarding(agentId),
      ]);
      if (typeof added === "object") {
        this.#logEgress({
          owner,
          agentId,
          ts: started,
          method: request.method,
          scheme,
          host,
          path,
          status: added.status,
          allowed: false,
          durationMs: Date.now() - started,
        });
        return added;
      }
      if (added !== undefined) {
        credential = added;
      }
      // Redirects return to the sandbox so credentials never leak and every redirect hop is re-checked and logged.
      const pushes = credential === undefined ? undefined : pushesIn(forwarded);
      const token = forwarded.headers.get("authorization");
      const response = await this.#forward(forwarded, route, runners, credential);
      const copy = deployedTestCopy(forwarded);
      if (credential === "cloudflare-deploy" && copy !== undefined && response.ok) {
        this.ctx.waitUntil(this.#recordTestCopy(agentId, copy));
      }
      if (deletedCopy !== undefined && response.ok) {
        this.ctx.waitUntil(this.#revokeLentLogin(deletedCopy));
      }
      if (pushes !== undefined && response.ok) {
        this.ctx.waitUntil(this.#recordPushes(agentId, pushes(response), token ?? ""));
      }
      if (
        route === "off" &&
        this.ctx.props.agentId &&
        credential === undefined &&
        (response.status === 403 ||
          response.status === 429 ||
          response.headers.get("cf-mitigated") === "challenge")
      ) {
        this.ctx.waitUntil(this.#suggestRoute(agentId));
      }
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
      const contentType = response.headers.get("content-type");
      if (contentType !== null) {
        entry.contentType = contentType;
      }
      this.#logEgress(entry);
      return response.webSocket ? upgraded(response) : response;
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

  /** Tells Control which commits the agent put on GitHub, so that their checks and builds count as its own. */
  async #recordPushes(
    agentId: string,
    found: Promise<Array<Push | Merge>>,
    authorization: string,
  ): Promise<void> {
    try {
      const resolved = await Promise.all(
        (await found).map((one) => ("sha" in one ? one : mergedCommit(one, authorization))),
      );
      const pushes = resolved.filter((push): push is Push => push !== undefined);
      if (pushes.length > 0) {
        await this.#control().recordPushes(agentId, pushes);
      }
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(JSON.stringify({ event: "pushes_unrecorded", error: formatError(error) }));
    }
  }

  /** Tells Control who deployed a test copy, so that what it costs counts as that agent's. */
  async #recordTestCopy(agentId: string, worker: string): Promise<void> {
    try {
      await this.#control().recordTestCopy(agentId, worker);
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(JSON.stringify({ event: "test_copy_unrecorded", error: formatError(error) }));
    }
  }

  /** Tells Control that a test copy is gone, whose name another Worker could take. */
  async #revokeLentLogin(worker: string): Promise<void> {
    try {
      await this.#control().revokeLentLogin(worker);
    } catch (error) {
      // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
      console.error(JSON.stringify({ event: "lent_login_unrevoked", error: formatError(error) }));
    }
  }

  #control() {
    return exports.Control.getByName(controlNameForOwner(this.ctx.props.owner, this.env.OWNER));
  }

  /** What the sandbox puts in its environment, and secrets on their way into a page or off one. Pages in its Chrome must not reach this. */
  async #environment(url: URL, request: Request, agentId: string): Promise<Response> {
    if (url.protocol !== "https:" || isFromBrowser(request.headers)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.pathname === NETWORK_CHECK_PATH) {
      return new Response(null, { status: 204 });
    }
    if (url.pathname.startsWith("/browser/")) {
      const { target, agentId: caller, owner } = this.ctx.props;
      if (target !== "sandbox" || !caller || url.port || url.search) {
        return new Response("Forbidden", { status: 403 });
      }
      const part = browser.parts.find(({ sha256 }) => url.pathname === `/browser/${sha256}`);
      if (!part) {
        return new Response("Unknown browser part", { status: 404 });
      }
      const { sha256, size } = part;
      const key = `runtime/browser/${sha256}`;
      if (request.method === "PUT" && owner === this.env.OWNER) {
        if (!request.body || Number(request.headers.get("content-length")) !== size) {
          return new Response("Wrong part size", { status: 400 });
        }
        // R2 rejects writes whose body does not match the supplied checksum.
        await this.env.FILES.put(key, request.body.pipeThrough(new FixedLengthStream(size)), {
          sha256,
        });
        return new Response(null, { status: 204 });
      }
      if (request.method !== "GET") {
        return new Response("Forbidden", { status: 403 });
      }
      const object = await this.env.FILES.get(key);
      if (!object || object.size !== size) {
        return new Response("Browser part not installed", { status: 404 });
      }
      return new Response(object.body, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(size),
          "cache-control": "no-store",
        },
      });
    }
    const image = /^\/project-image\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (image !== undefined) {
      const { target, owner } = this.ctx.props;
      if (target !== "sandbox" || url.port || url.search || request.method !== "GET") {
        return new Response("Forbidden", { status: 403 });
      }
      const object = await this.env.FILES.get(projectImageKey(owner, image), {
        range: request.headers,
      });
      return object === null
        ? new Response("No such image", { status: 404 })
        : new Response(object.body, { status: 206, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/knowledge-base") {
      const { target, agentId: caller } = this.ctx.props;
      if (target !== "sandbox" || !caller || url.port || url.search || request.method !== "GET") {
        return new Response("Forbidden", { status: 403 });
      }
      const mounted = await exports.Agent.getByName(caller).loadKnowledgeBase();
      return new Response(null, { status: mounted ? 204 : 503 });
    }
    if (url.pathname === "/knowledge-base-image") {
      const { target, owner, agentId: caller } = this.ctx.props;
      if (
        target !== "sandbox" ||
        !caller ||
        owner !== this.env.OWNER ||
        this.env.KNOWLEDGE_BASE === "off" ||
        url.port ||
        url.search ||
        request.method !== "GET"
      ) {
        return new Response("Forbidden", { status: 403 });
      }
      const object = await this.env.KB.get(KB_OBJECT, { range: request.headers });
      return object === null
        ? new Response("No knowledge base image", { status: 404 })
        : new Response(object.body, { status: 206, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/choice") {
      const { target, owner, agentId: caller } = this.ctx.props;
      if (target !== "sandbox" || !caller || url.port || url.search) {
        return new Response("Forbidden", { status: 403 });
      }
      return choiceRequest(
        request,
        () => exports.Agent.getByName("choice").choiceSurface(),
        (provider) => this.#control().credential(owner, provider),
      );
    }
    if (url.pathname === SIGN_IN_PATH || url.pathname === MEMORY_PATH) {
      if (this.ctx.props.target !== "sandbox" || !this.ctx.props.agentId) {
        return new Response("Forbidden", { status: 403 });
      }
      return url.pathname === SIGN_IN_PATH
        ? this.#antigravitySignIn(request, agentId)
        : this.#antigravityMemory(request, agentId);
    }
    const ticket = /^\/typed\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (ticket !== undefined) {
      const typed = await this.#control().redeemTypedSecret(agentId, ticket);
      return typed === undefined
        ? new Response("Not found", { status: 404 })
        : Response.json(typed, { headers: { "cache-control": "no-store" } });
    }
    const taken = /^\/kept\/([\w-]+)$/.exec(url.pathname)?.[1];
    if (taken !== undefined) {
      const kept =
        request.method === "POST" ? parseKept(tryParseJsonObject(await request.text())) : undefined;
      if (kept === undefined) {
        return new Response("Not a secret.", { status: 400 });
      }
      const result = await this.#control().keepTaken(agentId, taken, kept);
      return "said" in result
        ? new Response(result.said)
        : new Response(result.error, { status: 409 });
    }
    return new Response(await this.#control().agentSecretExports(agentId), {
      headers: { "cache-control": "no-store" },
    });
  }

  /** The files the Antigravity CLI is signed in by: put by the machine of a sign-in, fetched by a sandbox that runs it. */
  async #antigravitySignIn(request: Request, agentId: string): Promise<Response> {
    const { owner } = this.ctx.props;
    const ticket = request.headers.get(SIGN_IN_HEADER);
    if (request.method === "PUT") {
      const files = (await request.text()).trim();
      if (files === "" || files.length > MOST_SIGN_IN_CHARS) {
        return new Response("Not a sign-in", { status: 400 });
      }
      const isKept = await this.#control().keepAntigravitySignIn(
        owner,
        agentId,
        files,
        ticket ?? "",
      );
      return new Response(null, { status: isKept ? 204 : 403 });
    }
    if (
      request.method !== "GET" ||
      !ticket ||
      !(await exports.Agent.getByName(agentId).consumeAntigravityStart(owner, ticket))
    ) {
      return new Response("Forbidden", { status: 403 });
    }
    const files = await this.#control().antigravitySignIn(owner, agentId);
    return files === undefined
      ? new Response("Not signed in to Antigravity", { status: 404 })
      : new Response(files, { headers: { "cache-control": "no-store" } });
  }

  /** What the Antigravity CLI remembers of the agent's conversation, which only that agent's own machine can reach. */
  async #antigravityMemory(request: Request, agentId: string): Promise<Response> {
    const { owner } = this.ctx.props;
    const key = memoryKey(owner, agentId);
    if (request.method === "GET") {
      const kept = await this.env.FILES.get(key);
      return kept === null
        ? new Response("Nothing kept", { status: 404 })
        : new Response(kept.body, { headers: { "cache-control": "no-store" } });
    }
    const size = Number(request.headers.get("content-length"));
    if (request.method !== "PUT" || request.body === null || !(size > 0)) {
      return new Response("Not a memory", { status: 400 });
    }
    // R2 needs the length up front.
    await this.env.FILES.put(key, request.body.pipeThrough(new FixedLengthStream(size)), {
      httpMetadata: { contentType: "application/zstd" },
      customMetadata: { owner, agentId },
    });
    return new Response(null, { status: 204 });
  }

  async #secretHosts(agentId: string): Promise<ReadonlyArray<string>> {
    const known = secretHostsOf.get(agentId);
    if (known !== undefined && known.until > Date.now()) {
      return known.hosts;
    }
    const hosts = await this.#control().agentSecretHosts(agentId);
    for (const [id, { until }] of secretHostsOf) {
      if (until > Date.now()) {
        break;
      }
      secretHostsOf.delete(id);
    }
    secretHostsOf.delete(agentId);
    secretHostsOf.set(agentId, { until: Date.now() + SECRET_HOSTS_MS, hosts });
    return hosts;
  }

  async #addCredentials(
    request: Request,
    headers: Headers,
    agentId: string,
  ): Promise<string | Response | undefined> {
    const parsedUrl = new URL(request.url);
    const host = parsedUrl.hostname.toLowerCase().replace(/\.+$/, "");
    const { pathname: path } = parsedUrl;
    const hosts = await this.#secretHosts(agentId);
    const rawSecrets = hosts.some((pattern) => matchDomainPattern(host, pattern))
      ? await this.#control().agentSecretHeaders(agentId, host, path)
      : [];
    // agent-rule (not a user rule): 2026-12-30 — Control owns VM access; a guest must not use account keys to reach sibling machines.
    const secrets =
      host === "api.e2b.dev"
        ? rawSecrets.filter(({ secret }) => secret !== "E2B_API_KEY")
        : host === "api.sailresearch.com" || host === "sailbox-api.sailresearch.com"
          ? rawSecrets.filter(({ secret }) => secret !== "SAIL_API_KEY")
          : rawSecrets;
    if (
      secrets.length > 0 &&
      isCloudflareBuildsPath(host, path) &&
      !buildsRequestAllowed(request.method, path)
    ) {
      return new Response(
        "Refused: Workers Builds requests from sandboxes are limited to reads and retries.",
        { status: 403 },
      );
    }
    for (const { name, value } of secrets) {
      headers.set(name, value);
    }
    const added = secrets.map(({ secret }) => secret);
    if (CREDENTIAL_HOST_SET.has(host) && !secrets.some(({ name }) => name === "authorization")) {
      const protectedRepos = this.#protectedRepos();
      const matchedProtected = protectedRepos.filter((repo) =>
        isGitHubWriteToRepo(request.method, host, path, parsedUrl.search, repo),
      );
      if (matchedProtected.length > 0) {
        const agentRepo = (await this.#agentRepo(agentId))?.trim().toLowerCase();
        // agent-rule (not a user rule): 2026-12-30 — block unrelated sandboxes from pushing to the live service repository with the general GitHub login.
        if (
          agentRepo === undefined ||
          !matchedProtected.every((repo) => repo.trim().toLowerCase() === agentRepo)
        ) {
          return new Response(
            "Refused: only an agent started on this repository may write to it with the general GitHub login.",
            { status: 403 },
          );
        }
      } else if (protectedRepos.length > 0 && isGitHubGraphQLRequest(request.method, host, path)) {
        const agentRepo = (await this.#agentRepo(agentId))?.toLowerCase();
        const otherProtected = protectedRepos.filter(
          (repo) => repo.trim().toLowerCase() !== agentRepo,
        );
        if (otherProtected.length > 0) {
          const bodyText = await request.clone().text();
          // agent-rule (not a user rule): 2026-12-30 — block unrelated sandboxes from mutating protected repositories via GitHub GraphQL.
          if (isGitHubGraphQLWriteBlocked(bodyText, otherProtected)) {
            return new Response(
              "Refused: only an agent started on a protected repository may run git, branch-protection, or targeted mutations on it via GitHub GraphQL.",
              { status: 403 },
            );
          }
        }
      }
      const token = await this.#control().secret(this.ctx.props.owner, "github");
      if (token !== undefined) {
        added.push("github");
        headers.set(
          "authorization",
          host === "github.com" ? `Basic ${btoa(`x-access-token:${token}`)}` : `Bearer ${token}`,
        );
      }
    }
    if (
      host === "api.cloudflare.com" &&
      path === CLOUDFLARE_ANALYTICS_PATH &&
      !headers.has("authorization")
    ) {
      const key = await this.#control().secret(this.ctx.props.owner, "cloudflare-analytics");
      if (key !== undefined) {
        added.push("cloudflare-analytics");
        headers.set("authorization", `Bearer ${key}`);
      }
    }
    return added.length === 0 ? undefined : added.join(", ");
  }

  #protectedRepos(): Array<string> {
    const repo = (this.env.SERVICE_REPO ?? "").trim();
    return repo === "" ? [] : [repo];
  }

  async #agentRepo(agentId: string): Promise<string | undefined> {
    return this.#control()
      .agentRepo(agentId)
      .catch(async () => (await this.#control().agent(this.ctx.props.owner, agentId))?.repo);
  }

  async #forward(
    request: Request,
    route: NetworkRoute,
    runners: Array<string>,
    credential?: string,
  ): Promise<Response> {
    if (route !== "off") {
      if (credential === undefined && !request.headers.has("upgrade")) {
        for (const id of runners) {
          const runner = exports.Runner.getByName(runnerDoName(this.ctx.props.owner, id));
          if (await runner.sharesNetwork()) {
            return runner.route(request);
          }
        }
      }
      if (route !== "on") {
        const reason =
          credential !== undefined
            ? "Platform credentials cannot be routed"
            : request.headers.has("upgrade")
              ? "WebSocket upgrades cannot be routed"
              : `Required ${route} is offline or not sharing its network`;
        return new Response(reason, { status: 503 });
      }
    }
    return fetch(request, { redirect: "manual" });
  }

  /** Fetches a public https image for native UI views while enforcing egress host boundaries. */
  async fetchPublicImage(url: string): Promise<MirroredImage | { error: string }> {
    return fetchPublicImage(url, {
      blockedHosts: [this.env.CLOUD_AGENTS_DOMAIN, this.env.ACCESS_TEAM_DOMAIN],
      hostAllowed: (host) => sandboxDomainAllowed(host, this.ctx.props.allowedDomains, this.env),
    });
  }

  /** Fetches a venue page's OpenGraph/Twitter preview image when a map place has no explicit photo. */
  async fetchPagePreviewImage(url: string): Promise<MirroredImage | undefined> {
    return fetchPagePreviewImage(url, {
      blockedHosts: [this.env.CLOUD_AGENTS_DOMAIN, this.env.ACCESS_TEAM_DOMAIN],
      hostAllowed: (host) => sandboxDomainAllowed(host, this.ctx.props.allowedDomains, this.env),
    });
  }

  /**
   * Optional Google Places enrichment for map views. Reads `GOOGLE_PLACES_API_KEY` from `Control`
   * inside stateless `Egress` so the key never enters `Agent` or sandboxes.
   */
  async enrichPlaces(
    queries: ReadonlyArray<PlaceEnrichQuery>,
  ): Promise<Array<PlaceEnrichResult | undefined>> {
    const { agentId, allowedDomains } = this.ctx.props;
    if (
      agentId === undefined ||
      queries.length === 0 ||
      !sandboxDomainAllowed("places.googleapis.com", allowedDomains, this.env)
    ) {
      return [];
    }
    const apiKey = await this.#control().agentSecretValue(agentId, "GOOGLE_PLACES_API_KEY");
    if (apiKey === undefined || apiKey.trim() === "") {
      return [];
    }
    const key = apiKey.trim();
    const blockedHosts = [this.env.CLOUD_AGENTS_DOMAIN, this.env.ACCESS_TEAM_DOMAIN];
    // agent-default (not a user rule): 2026-12-27 — keeps Places enrichment bounded in wall time and fan-out.
    const batch = 5;
    const results: Array<PlaceEnrichResult | undefined> = Array.from(
      { length: queries.length },
      () => undefined,
    );
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(batch, queries.length) }, async () => {
        for (;;) {
          const index = next;
          next += 1;
          const query = queries[index];
          if (query === undefined) {
            return;
          }
          results[index] = await enrichPlaceWithGooglePlaces(query, key, { blockedHosts });
        }
      }),
    );
    return results;
  }

  /** Asks Gmail itself with the sign-in that agents read email through, as Google's server for them hands out no files. */
  async #readGmail(url: URL): Promise<Response> {
    const { target = "" } = this.ctx.props;
    const connector = await this.#control().connector(target);
    if (connector === undefined || !isGmail(connector)) {
      return new Response(`${target} is no connection to Gmail`, { status: 403 });
    }
    return this.#signedIn(connector, url, new Request(url));
  }

  /** The files of an email, for an agent whose `target` is a connection to Gmail. */
  async gmailFiles(messageId: string): Promise<MailFiles> {
    const response = await this.#readGmail(messageAddress(messageId));
    return response.ok
      ? { files: filesIn(parseJsonObject(await response.text())["payload"]) }
      : { problem: await googleProblem(response) };
  }

  /** What is in one of them, or an answer that isn't ok and says why. */
  async gmailFile(messageId: string, attachmentId: string): Promise<Response> {
    const response = await this.#readGmail(attachmentAddress(messageId, attachmentId));
    return response.ok
      ? new Response(response.body?.pipeThrough(fileBytes()))
      : new Response(await googleProblem(response), { status: response.status });
  }

  /** Sends a draft through the owner's own sign-in to Gmail, once, and only when they approved it. */
  async sendDraft(draft: DraftToSend, { taskId, key }: Omit<ApprovedCall, "agentId">) {
    const { agentId, target } = this.ctx.props;
    if (agentId === undefined || target === undefined) {
      return { problem: "Only an agent’s approved email goes out here.", isSent: false } as const;
    }
    const call = { agentId, taskId, key };
    const control = this.#control();
    let isClaimed = false;
    const claim = async () => {
      isClaimed = await control.claimSend(target, call);
      return isClaimed;
    };
    const send = async (stale?: string): Promise<OwnSend> => {
      const given = await control.senderToken(target, call, stale);
      return "problem" in given
        ? { ...given, isSent: false }
        : sendDraft(draft, given.token, claim, (token) =>
            stale === undefined ? send(token) : undefined,
          );
    };
    try {
      return await send();
    } catch (error) {
      return { problem: formatError(error), isSent: isClaimed ? "unknown" : false } as const;
    }
  }

  /** Runs a native Claude artifact API call with the owner's Anthropic OAuth login. */
  async claudeArtifact(call: ClaudeArtifactRpcCall): Promise<ArtifactRpcResult> {
    const control = this.#control();
    let token: string | undefined;
    try {
      token = await control.renewedOAuthSecret(this.ctx.props.owner, "anthropic");
    } catch (error) {
      if (!missingMethod(error, "renewedOAuthSecret")) {
        throw error;
      }
      const fallback = await control.renewedSecret(this.ctx.props.owner, "anthropic");
      token = fallback?.startsWith("sk-ant-oat") === true ? fallback : undefined;
    }
    if (token === undefined) {
      return {
        ok: false,
        error:
          "Claude artifacts require an Anthropic OAuth sign-in (Settings → Models → Anthropic).",
      };
    }
    const decoded = decodeClaudeArtifactRpcCall(call);
    const result = await runClaudeArtifact(token, decoded, {
      ...(this.ctx.props.agentId !== undefined && { sessionId: this.ctx.props.agentId }),
    });
    return result.ok
      ? {
          ok: true,
          dataJson: JSON.stringify(result.data),
          ...(result.file && { file: result.file }),
        }
      : result;
  }

  /** Runs a native Radius artifact API call with the owner's Radius login or API key. */
  async radiusArtifact(call: RadiusArtifactCall): Promise<ArtifactRpcResult> {
    const token = await this.#control().renewedSecret(this.ctx.props.owner, "radius");
    if (token === undefined) {
      return {
        ok: false,
        error: "Radius artifacts require a Radius sign-in or API key (Settings → Models → Radius).",
      };
    }
    const result = await runRadiusArtifact(token, call);
    return result.ok
      ? {
          ok: true,
          dataJson: JSON.stringify(result.data),
          ...(result.file && { file: result.file }),
        }
      : result;
  }

  #logEgress(entry: EgressLogEntry): void {
    const control = exports.Control.getByName(controlNameForOwner(entry.owner, this.env.OWNER));
    this.ctx.waitUntil(logEgress(control, entry));
  }
}

/** The commit a pull request was merged as; none while it only waits to be. */
async function mergedCommit(
  { pullRequest }: Merge,
  authorization: string,
): Promise<Push | undefined> {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { authorization, "content-type": "application/json", "user-agent": "cloud-agents" },
    body: JSON.stringify({
      query:
        "query ($id: ID!) { node(id: $id) { ... on PullRequest { mergeCommit { oid } repository { nameWithOwner } } } }",
      variables: { id: pullRequest },
    }),
  });
  return mergedIn(await response.text());
}

/** Cloudflare adds these headers on the way into a container; with both twice, Node refuses the WebSocket. */
function upgraded(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("connection");
  headers.delete("upgrade");
  return new Response(null, { status: 101, headers, webSocket: response.webSocket });
}

function forwardWithBearer(url: URL, request: Request, token: string): Promise<Response> {
  const forwarded = new Request(url, request);
  forwarded.headers.set("authorization", `Bearer ${token}`);
  // Redirects return to the caller so the credential never follows one to another host.
  return fetch(forwarded, { redirect: "manual" });
}
