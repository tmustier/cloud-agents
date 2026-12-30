import { logEgress } from "./egress-log";
import { connectEntry } from "./egress-policy";
import { RunnerNetwork } from "./runner-network";
import { DurableObject, exports } from "cloudflare:workers";
import { controlNameForOwner } from "./auth";
import { formatError, isJsonObject } from "./parse";
import { missingMethod } from "./session-queries";
import {
  decodeRunnerDataFrame,
  encodeRunnerDataFrame,
  isTunnelPort,
  parseRunnerControlMessage,
} from "./runner-protocol";
import type { RunnerControlMessage, RunnerPresenceUpdate } from "./runner-protocol";
import { objectName } from "./object-name.ts";
import { closeReason } from "./websocket-close.ts";

type DaemonAttachment = {
  role: "daemon";
  epoch: number;
  owner: string;
  runnerId: string;
  tokenHash?: string;
  connectedAt: number;
  network?: boolean;
  connect?: boolean;
};

type AgentAttachment = {
  role: "agent";
  epoch: number;
  sessionId: string;
  token: string;
  cwd?: string;
  opened: boolean;
};

type SocketAttachment = DaemonAttachment | AgentAttachment;

type RunnerMeta = {
  owner: string;
  runnerId: string;
  epoch: number;
};

/**
 * Durable Object bridge for one owner's paired outbound runner (e.g. a Mac with Rex and local tools).
 * Uses WebSocket Hibernation to hold a single outbound connection from the runner daemon and
 * multiplex concurrent Agent `pi-env` stdio sessions onto it with epoch fencing.
 */
export class Runner extends DurableObject<Env> {
  readonly #network = new RunnerNetwork();

  #sharing(tunnel = false): WebSocket | undefined {
    const daemon = this.#activeDaemon(this.#meta().epoch);
    if (daemon === undefined) {
      return undefined;
    }
    const info = readAttachment(daemon);
    return info?.role === "daemon" && info.network && (!tunnel || info.connect)
      ? daemon
      : undefined;
  }

  closeTunnels(agentId: string): void {
    this.#network.closeTunnels(agentId);
  }

  sharesNetwork(tunnel = false): boolean {
    return this.#sharing(tunnel) !== undefined;
  }

  async #daemonIfAuthorized(meta: RunnerMeta): Promise<WebSocket | undefined> {
    const daemon = meta.epoch > 0 ? this.#activeDaemon(meta.epoch) : undefined;
    if (daemon === undefined) {
      return undefined;
    }
    const control = exports.Control.getByName(controlNameForOwner(meta.owner, this.env.OWNER));
    const activeHash = await control
      .runnerTokenHash(meta.owner, meta.runnerId)
      .catch((error: unknown) => {
        if (missingMethod(error, "runnerTokenHash")) {
          return "unknown" as const;
        }
        throw error;
      });
    if (activeHash === "unknown") {
      return daemon;
    }
    const attachment = readAttachment(daemon);
    if (
      activeHash === undefined ||
      attachment?.role !== "daemon" ||
      attachment.tokenHash !== activeHash
    ) {
      await this.disconnect("runner token invalid");
      return undefined;
    }
    return daemon;
  }

  async route(request: Request): Promise<Response> {
    const meta = this.#meta();
    if ((await this.#daemonIfAuthorized(meta)) === undefined) {
      return new Response("Runner isn't sharing its network", { status: 503 });
    }
    const daemon = this.#sharing();
    if (daemon === undefined) {
      return new Response("Runner isn't sharing its network", { status: 503 });
    }
    return this.#network.fetch(daemon, request);
  }

  #meta(): RunnerMeta {
    const stored = this.ctx.storage.kv.get<RunnerMeta>("meta");
    if (stored !== undefined) {
      return stored;
    }
    const name = objectName(this.ctx) ?? "";
    const colon = name.indexOf(":");
    const owner = colon > 0 ? name.slice(0, colon) : this.env.OWNER;
    const runnerId = colon > 0 ? name.slice(colon + 1) : name || "default";
    return { owner, runnerId, epoch: 0 };
  }

  #saveMeta(meta: RunnerMeta): void {
    this.ctx.storage.kv.put("meta", meta);
  }

  #activeDaemon(epoch: number): WebSocket | undefined {
    const daemon = this.ctx.getWebSockets(`daemon:${epoch}`)[0];
    return daemon?.readyState === WebSocket.OPEN ? daemon : undefined;
  }

  isOnline(): boolean {
    const meta = this.#meta();
    return meta.epoch > 0 && this.#activeDaemon(meta.epoch) !== undefined;
  }

  async disconnect(reason: string): Promise<void> {
    const meta = this.#meta();
    const nextMeta: RunnerMeta = { ...meta, epoch: meta.epoch + 1 };
    this.#saveMeta(nextMeta);
    this.#network.disconnect();
    const message = closeReason(reason);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(4001, message);
      } catch {
        // Ignore already-closed sockets.
      }
    }
    await this.#reportPresence(meta.owner, meta.runnerId, { online: false });
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return Response.json({ online: this.isOnline() });
    }

    if (url.pathname === "/browser") {
      const ts = Date.now();
      const { owner, runnerId } = this.#meta();
      const agentId = request.headers.get("x-agent-id");
      const host = request.headers.get("x-host");
      const port = Number(request.headers.get("x-port"));
      if (!agentId || !host || !isTunnelPort(port)) {
        return new Response(null, { status: 400 });
      }
      const control = exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER));
      if ((await this.#daemonIfAuthorized(this.#meta())) === undefined) {
        return new Response(null, { status: 503 });
      }
      const { runners } = await control.forwarding(agentId);
      const daemon = this.#sharing(true);
      if (!daemon || !runners.includes(runnerId)) {
        return new Response(null, { status: 503 });
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      this.#network.tunnel(daemon, server, agentId, `${host}:${port}`, (status, bytes) => {
        const entry = connectEntry(owner, agentId, host, port, ts, status, bytes);
        this.ctx.waitUntil(
          logEgress(exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER)), entry),
        );
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/connect") {
      const owner = request.headers.get("x-runner-owner") ?? this.#meta().owner;
      const runnerId = request.headers.get("x-runner-id") ?? this.#meta().runnerId;
      const tokenHash = request.headers.get("x-runner-token-hash") ?? undefined;
      const prev = this.#meta();
      const nextEpoch = prev.epoch + 1;
      const nextMeta: RunnerMeta = { owner, runnerId, epoch: nextEpoch };
      this.#saveMeta(nextMeta);
      this.#network.disconnect();

      // Fence off and close any previous daemon and orphaned agent sessions from earlier epochs.
      for (const existing of this.ctx.getWebSockets()) {
        try {
          existing.close(4000, "runner reconnected");
        } catch {
          // Ignore already-closed sockets.
        }
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const attachment: DaemonAttachment = {
        role: "daemon",
        epoch: nextEpoch,
        owner,
        runnerId,
        ...(tokenHash !== undefined && tokenHash !== "" && { tokenHash }),
        connectedAt: Date.now(),
      };
      this.ctx.acceptWebSocket(server, ["daemon", `daemon:${nextEpoch}`]);
      server.serializeAttachment(attachment);
      await this.#reportPresence(owner, runnerId, { online: true });
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/session") {
      const meta = this.#meta();
      const daemon = await this.#daemonIfAuthorized(meta);
      if (daemon === undefined) {
        return new Response(`Runner ${meta.runnerId} is offline`, { status: 503 });
      }
      const sessionId = request.headers.get("x-session-id") ?? crypto.randomUUID().slice(0, 12);
      const token = request.headers.get("x-pi-env-token") ?? "";
      const cwd = request.headers.get("x-cwd") ?? undefined;
      if (token === "") {
        return new Response("Missing pi-env token", { status: 400 });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const attachment: AgentAttachment =
        cwd !== undefined && cwd !== ""
          ? { role: "agent", epoch: meta.epoch, sessionId, token, cwd, opened: false }
          : { role: "agent", epoch: meta.epoch, sessionId, token, opened: false };
      this.ctx.acceptWebSocket(server, [
        "agent",
        `epoch:${meta.epoch}`,
        `session:${meta.epoch}:${sessionId}`,
      ]);
      server.serializeAttachment(attachment);
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not found", { status: 404 });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = readAttachment(ws);
    if (attachment === undefined) {
      return;
    }
    const meta = this.#meta();
    if (attachment.epoch !== meta.epoch) {
      try {
        ws.close(4000, "stale epoch");
      } catch {
        // Ignore already-closed socket.
      }
      return;
    }

    if (attachment.role === "daemon") {
      if (typeof message === "string") {
        const ctrl = parseRunnerControlMessage(message);
        if (ctrl && "id" in ctrl) {
          this.#network.control(ctrl);
          return;
        }
        if (ctrl === undefined) {
          return;
        }
        if (ctrl.type === "ping") {
          ws.send(JSON.stringify({ type: "pong", ts: ctrl.ts }));
          return;
        }
        if (ctrl.type === "hello") {
          if ((await this.#daemonIfAuthorized(meta)) === undefined) {
            return;
          }
          ws.serializeAttachment({
            ...attachment,
            network: ctrl.capabilities.includes("network"),
            connect: ctrl.capabilities.includes("connect"),
          });
          await this.#reportPresence(attachment.owner, attachment.runnerId, {
            online: true,
            hostname: ctrl.hostname,
            platform: ctrl.platform,
            defaultCwd: ctrl.cwd,
            capabilities: ctrl.capabilities,
          });
          return;
        }
        if (ctrl.type === "log") {
          const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${ctrl.sessionId}`)[0];
          if (agentWs !== undefined) {
            try {
              agentWs.send(ctrl.line);
            } catch {
              // Ignore closed agent socket.
            }
          }
          return;
        }
        if (ctrl.type === "close") {
          const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${ctrl.sessionId}`)[0];
          if (agentWs !== undefined) {
            try {
              agentWs.close(1000, closeReason(ctrl.reason ?? "runner session closed"));
            } catch {
              // Ignore already-closed socket.
            }
          }
          return;
        }
        return;
      }

      const decoded = decodeRunnerDataFrame(new Uint8Array(message));
      if (decoded === undefined) {
        return;
      }
      if (decoded.sessionId.startsWith("net:")) {
        this.#network.data(decoded.sessionId, decoded.payload);
        return;
      }
      const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${decoded.sessionId}`)[0];
      if (agentWs !== undefined) {
        try {
          agentWs.send(decoded.payload);
        } catch {
          // Ignore closed agent socket.
        }
      }
      return;
    }

    // Message from Agent session WebSocket → handle "ready" handshake or relay binary pi-env bytes to live daemon.
    const daemon = this.#activeDaemon(meta.epoch);
    if (daemon === undefined) {
      try {
        ws.close(1011, "runner offline");
      } catch {
        // Ignore already-closed socket.
      }
      return;
    }
    if (typeof message === "string") {
      if (message === "ready" && !attachment.opened) {
        const nextAttachment: AgentAttachment = { ...attachment, opened: true };
        ws.serializeAttachment(nextAttachment);
        const openMessage: RunnerControlMessage =
          attachment.cwd !== undefined
            ? {
                type: "open",
                sessionId: attachment.sessionId,
                token: attachment.token,
                cwd: attachment.cwd,
              }
            : { type: "open", sessionId: attachment.sessionId, token: attachment.token };
        try {
          daemon.send(JSON.stringify(openMessage));
        } catch {
          ws.close(1011, "failed to reach runner daemon");
        }
      }
      return;
    }
    try {
      daemon.send(encodeRunnerDataFrame(attachment.sessionId, new Uint8Array(message)));
    } catch {
      ws.close(1011, "runner send failed");
    }
  }

  override async webSocketClose(ws: WebSocket, _code: number, reason: string): Promise<void> {
    await this.#handleSocketEnd(ws, reason || "closed");
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.#handleSocketEnd(ws, "socket error");
  }

  async #handleSocketEnd(ws: WebSocket, reason: string): Promise<void> {
    const attachment = readAttachment(ws);
    if (attachment === undefined) {
      return;
    }
    const meta = this.#meta();
    if (attachment.epoch !== meta.epoch) {
      return;
    }
    if (attachment.role === "daemon") {
      this.#network.disconnect();
      const message = closeReason(`runner disconnected: ${reason}`);
      for (const agentWs of this.ctx.getWebSockets(`epoch:${meta.epoch}`)) {
        try {
          agentWs.close(1012, message);
        } catch {
          // Ignore already-closed socket.
        }
      }
      await this.#reportPresence(attachment.owner, attachment.runnerId, { online: false });
      return;
    }
    const daemon = this.#activeDaemon(meta.epoch);
    if (daemon !== undefined) {
      try {
        daemon.send(JSON.stringify({ type: "close", sessionId: attachment.sessionId, reason }));
      } catch {
        // Ignore closed daemon socket.
      }
    }
  }

  async #reportPresence(
    owner: string,
    runnerId: string,
    update: RunnerPresenceUpdate,
  ): Promise<void> {
    await exports.Control.getByName(controlNameForOwner(owner, this.env.OWNER))
      .updateRunnerPresence(owner, runnerId, update)
      .catch((error: unknown) => {
        // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
        console.error(
          JSON.stringify({
            event: "runner_presence_failed",
            runnerId,
            online: update.online,
            error: formatError(error),
          }),
        );
      });
  }
}

function readAttachment(ws: WebSocket): SocketAttachment | undefined {
  const value: unknown = ws.deserializeAttachment();
  if (!isJsonObject(value)) {
    return undefined;
  }
  const role = value["role"];
  const epoch = value["epoch"];
  if (typeof epoch !== "number") {
    return undefined;
  }
  if (role === "daemon") {
    const owner = value["owner"];
    const runnerId = value["runnerId"];
    const connectedAt = value["connectedAt"];
    if (
      typeof owner === "string" &&
      typeof runnerId === "string" &&
      typeof connectedAt === "number"
    ) {
      const tokenHash = value["tokenHash"];
      return {
        role: "daemon",
        epoch,
        owner,
        runnerId,
        connectedAt,
        network: value["network"] === true,
        connect: value["connect"] === true,
        ...(typeof tokenHash === "string" && { tokenHash }),
      };
    }
  }
  if (role === "agent") {
    const sessionId = value["sessionId"];
    const token = value["token"];
    const opened = value["opened"];
    const cwd = value["cwd"];
    if (typeof sessionId === "string" && typeof token === "string" && typeof opened === "boolean") {
      return typeof cwd === "string"
        ? { role: "agent", epoch, sessionId, token, cwd, opened }
        : { role: "agent", epoch, sessionId, token, opened };
    }
  }
  return undefined;
}
