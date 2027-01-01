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

// agent-default (not a user rule): 2026-12-31 — how long a runner may take to start its helper and pass on its first output.
export const ANSWER_MS = 15_000;
// agent-default (not a user rule): 2026-12-31 — the runner pings every 25 s, so this is two missed pings and some delay.
export const SILENCE_MS = 60_000;
// agent-default (not a user rule): 2026-12-31 — how often an unused helper is tried again, and one that failed.
export const RECHECK_MS = 5 * 60_000;
export const FAILED_RECHECK_MS = 30_000;

/** What is known of the runner's helper, pi-env. It works once its first output has come all the way here. */
export type RunnerHelper =
  | { readonly kind: "unproven" }
  | { readonly kind: "works" }
  | { readonly kind: "failing"; readonly reason: string };

type HelperCheck = {
  readonly sessionId: string;
  readonly token: string;
  readonly sentAt: number;
  readonly log: string;
};

export type DaemonSessionPhase = "connecting" | "ready" | "closing";
export type AgentSessionPhase = "connecting" | "ready" | "closing";

export type DaemonAttachment = {
  readonly role: "daemon";
  readonly phase: DaemonSessionPhase;
  readonly epoch: number;
  readonly owner: string;
  readonly runnerId: string;
  readonly tokenHash?: string;
  readonly connectedAt: number;
  readonly network?: boolean;
  readonly connect?: boolean;
  readonly heardAt: number;
  readonly helper: RunnerHelper;
  /** Whether a ping came after the helper worked: a Mac that wakes for a few seconds doesn't get that far. */
  readonly isSteady: boolean;
  readonly check?: HelperCheck | undefined;
  readonly checkAt?: number | undefined;
};

export type AgentAttachment = {
  readonly role: "agent";
  readonly phase: AgentSessionPhase;
  readonly epoch: number;
  readonly sessionId: string;
  readonly token: string;
  /** When the runner was asked to start the helper, until its first output. */
  readonly openSentAt?: number | undefined;
};

export type SocketAttachment = DaemonAttachment | AgentAttachment;

export function daemonOnHello(
  attachment: DaemonAttachment,
  capabilities: ReadonlyArray<string>,
): DaemonAttachment {
  if (attachment.phase === "closing") {
    return attachment;
  }
  return {
    ...attachment,
    phase: "ready",
    network: capabilities.includes("network"),
    connect: capabilities.includes("connect"),
  };
}

export type AgentReadyTransition = {
  readonly next: AgentAttachment;
  readonly shouldOpen: boolean;
};

export function agentOnReady(attachment: AgentAttachment): AgentReadyTransition {
  if (attachment.phase !== "connecting") {
    return { next: attachment, shouldOpen: false };
  }
  return { next: { ...attachment, phase: "ready" }, shouldOpen: true };
}

export function attachmentOnClosing<T extends SocketAttachment>(attachment: T): T {
  return attachment.phase === "closing" ? attachment : { ...attachment, phase: "closing" };
}

/** What went wrong with the helper, or undefined while it may be used. */
function helperProblem(helper: RunnerHelper): string | undefined {
  return helper.kind === "failing" ? helper.reason : undefined;
}

function minuteOf(time: number): string {
  return `${new Date(time).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

type LastDaemon = { readonly reason: string; readonly heardAt: number };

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
  #heardAt = 0;

  #sharing(tunnel = false): WebSocket | undefined {
    const daemon = this.#activeDaemon(this.#meta().epoch);
    if (daemon === undefined) {
      return undefined;
    }
    const info = readAttachment(daemon);
    return info?.role === "daemon" &&
      info.phase === "ready" &&
      info.network &&
      (!tunnel || info.connect)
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
    if (daemon?.readyState !== WebSocket.OPEN) {
      return undefined;
    }
    const info = readAttachment(daemon);
    return info?.role === "daemon" && info.phase !== "closing" ? daemon : undefined;
  }

  #daemon(): { ws: WebSocket; info: DaemonAttachment } | undefined {
    const { epoch } = this.#meta();
    const ws = epoch > 0 ? this.#activeDaemon(epoch) : undefined;
    const info = ws === undefined ? undefined : readAttachment(ws);
    return ws !== undefined && info?.role === "daemon" ? { ws, info } : undefined;
  }

  /** Whether the runner can run commands: its helper has answered, and the runner hasn't gone silent. */
  isOnline(): boolean {
    const daemon = this.#daemon();
    return (
      daemon?.info.helper.kind === "works" && Date.now() - this.#lastHeard(daemon.info) < SILENCE_MS
    );
  }

  /** Whether it can run commands and has also stayed for a ping since. */
  isSteady(): boolean {
    return this.isOnline() && this.#daemon()?.info.isSteady === true;
  }

  #lastHeard(info: DaemonAttachment): number {
    return Math.max(info.heardAt, this.#heardAt);
  }

  #update(ws: WebSocket, change: Partial<DaemonAttachment>): void {
    const info = readAttachment(ws);
    if (info?.role === "daemon" && info.phase !== "closing") {
      writeAttachment(ws, { ...info, ...change });
    }
  }

  async #wakeBy(at: number): Promise<void> {
    const planned = await this.ctx.storage.getAlarm();
    if (planned === null || planned > at) {
      await this.ctx.storage.setAlarm(at);
    }
  }

  async #startCheck(ws: WebSocket): Promise<void> {
    const info = readAttachment(ws);
    if (info?.role !== "daemon" || info.phase !== "ready" || info.check !== undefined) {
      return;
    }
    const token = crypto.randomUUID().replaceAll("-", "");
    const sessionId = `check:${token.slice(0, 12)}`;
    const sentAt = Date.now();
    this.#update(ws, { check: { sessionId, token, sentAt, log: "" } });
    sendControl(ws, { type: "open", sessionId, token });
    await this.#wakeBy(sentAt + ANSWER_MS);
  }

  async #proved(ws: WebSocket): Promise<void> {
    const info = readAttachment(ws);
    if (info?.role !== "daemon" || info.phase === "closing") {
      return;
    }
    const checkAt = Date.now() + RECHECK_MS;
    this.#update(ws, { helper: { kind: "works" }, checkAt });
    if (info.helper.kind !== "works") {
      await this.#reportPresence(info.owner, info.runnerId, { online: true });
    }
  }

  async #failed(ws: WebSocket, reason: string): Promise<void> {
    const info = readAttachment(ws);
    if (info?.role !== "daemon" || info.phase === "closing") {
      return;
    }
    const checkAt = Date.now() + FAILED_RECHECK_MS;
    this.#update(ws, {
      helper: { kind: "failing", reason },
      isSteady: false,
      check: undefined,
      checkAt,
    });
    await this.#wakeBy(checkAt);
    if (helperProblem(info.helper) !== reason) {
      await this.#reportPresence(info.owner, info.runnerId, { online: false, problem: reason });
    }
  }

  override async alarm(): Promise<void> {
    const daemon = this.#daemon();
    if (daemon === undefined) {
      return;
    }
    const { ws, info } = daemon;
    const now = Date.now();
    const heardAt = this.#lastHeard(info);
    const waiting = this.ctx.getWebSockets(`epoch:${info.epoch}`).flatMap((agentWs) => {
      const agent = readAttachment(agentWs);
      return agent?.role === "agent" && agent.phase === "ready" && agent.openSentAt !== undefined
        ? [{ agentWs, sessionId: agent.sessionId, sentAt: agent.openSentAt }]
        : [];
    });
    const asked = [...waiting.map(({ sentAt }) => sentAt), info.check?.sentAt ?? Infinity];
    if (
      now - heardAt >= SILENCE_MS ||
      asked.some((sentAt) => now - sentAt >= ANSWER_MS && heardAt <= sentAt)
    ) {
      await this.#dropSilent(ws);
      return;
    }
    const hung = `pi-env started but did not answer within ${ANSWER_MS / 1000} s`;
    for (const { agentWs, sessionId, sentAt } of waiting) {
      if (now - sentAt >= ANSWER_MS) {
        sendControl(ws, { type: "close", sessionId, reason: hung });
        endAgentSession(agentWs, sessionId, 1011, hung);
        this.#update(ws, { checkAt: now });
      }
    }
    if (info.check !== undefined && now - info.check.sentAt >= ANSWER_MS) {
      const { sessionId, log } = info.check;
      sendControl(ws, { type: "close", sessionId, reason: hung });
      await this.#failed(ws, withLog(hung, log));
    }
    const { checkAt = Infinity } = this.#daemon()?.info ?? {};
    if (now >= checkAt) {
      await this.#startCheck(ws);
    }
    const next = this.#daemon()?.info;
    if (next !== undefined) {
      await this.#wakeBy(
        Math.min(
          heardAt + SILENCE_MS,
          next.check === undefined ? (next.checkAt ?? Infinity) : next.check.sentAt + ANSWER_MS,
          ...waiting.flatMap(({ sentAt }) =>
            now - sentAt < ANSWER_MS ? [sentAt + ANSWER_MS] : [],
          ),
        ),
      );
    }
  }

  async #dropSilent(ws: WebSocket): Promise<void> {
    const reason = "it stopped answering, as a machine does that sleeps or lost its network";
    await this.#handleSocketEnd(ws, reason);
    try {
      ws.close(4002, "no answer");
    } catch {
      // Ignore already-closed socket.
    }
  }

  /** Why no command can run here now, for the agent that tried. */
  #refusal(runnerId: string): string {
    const last = this.ctx.storage.kv.get<LastDaemon>("last");
    return last === undefined
      ? `Runner ${runnerId} is offline: it has not connected`
      : `Runner ${runnerId} is offline: ${last.reason}. Last heard from at ${minuteOf(last.heardAt)}`;
  }

  async disconnect(reason: string): Promise<void> {
    const meta = this.#meta();
    const nextMeta: RunnerMeta = { ...meta, epoch: meta.epoch + 1 };
    this.#saveMeta(nextMeta);
    this.#network.disconnect();
    const message = closeReason(reason);
    for (const ws of this.ctx.getWebSockets()) {
      const info = readAttachment(ws);
      if (info !== undefined) {
        if (info.role === "daemon" && info.epoch === meta.epoch) {
          this.#remember(info, reason);
        }
        ws.serializeAttachment(attachmentOnClosing(info));
      }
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
      const [authorized, { runners }] = await Promise.all([
        this.#daemonIfAuthorized(this.#meta()),
        control.forwarding(agentId),
      ]);
      if (authorized === undefined) {
        return new Response(null, { status: 503 });
      }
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
        const info = readAttachment(existing);
        if (info !== undefined) {
          existing.serializeAttachment(attachmentOnClosing(info));
        }
        try {
          existing.close(4000, "runner reconnected");
        } catch {
          // Ignore already-closed sockets.
        }
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const now = Date.now();
      const attachment: DaemonAttachment = {
        role: "daemon",
        phase: "connecting",
        epoch: nextEpoch,
        owner,
        runnerId,
        ...(tokenHash !== undefined && tokenHash !== "" && { tokenHash }),
        connectedAt: now,
        heardAt: now,
        helper: { kind: "unproven" },
        isSteady: false,
      };
      this.ctx.acceptWebSocket(server, ["daemon", `daemon:${nextEpoch}`]);
      server.serializeAttachment(attachment);
      await this.#wakeBy(now + SILENCE_MS);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/session") {
      const meta = this.#meta();
      const daemon = await this.#daemonIfAuthorized(meta);
      if (daemon === undefined) {
        return new Response(this.#refusal(meta.runnerId), { status: 503 });
      }
      const info = readAttachment(daemon);
      const problem = info?.role === "daemon" ? helperProblem(info.helper) : undefined;
      if (problem !== undefined) {
        await this.#startCheck(daemon);
        return new Response(
          `Runner ${meta.runnerId} is connected but can't run commands: ${problem}`,
          { status: 503 },
        );
      }
      const sessionId = request.headers.get("x-session-id") ?? crypto.randomUUID().slice(0, 12);
      const token = request.headers.get("x-pi-env-token") ?? "";
      if (token === "") {
        return new Response("Missing pi-env token", { status: 400 });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      const attachment: AgentAttachment = {
        role: "agent",
        phase: "connecting",
        epoch: meta.epoch,
        sessionId,
        token,
      };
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
    if (attachment.epoch !== meta.epoch || attachment.phase === "closing") {
      if (attachment.phase !== "closing") {
        ws.serializeAttachment(attachmentOnClosing(attachment));
      }
      try {
        ws.close(4000, "stale epoch");
      } catch {
        // Ignore already-closed socket.
      }
      return;
    }

    if (attachment.role === "daemon") {
      this.#heardAt = Date.now();
      if (typeof message === "string" || this.#heardAt - attachment.heardAt >= 1000) {
        this.#update(ws, { heardAt: this.#heardAt });
      }
      const { check } = attachment;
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
          if (attachment.helper.kind === "works" && !attachment.isSteady) {
            this.#update(ws, { isSteady: true });
            await this.#reportPresence(attachment.owner, attachment.runnerId, { online: true });
          }
          return;
        }
        if (ctrl.type === "hello") {
          if ((await this.#daemonIfAuthorized(meta)) === undefined) {
            return;
          }
          ws.serializeAttachment(daemonOnHello(attachment, ctrl.capabilities));
          await this.#reportPresence(attachment.owner, attachment.runnerId, {
            online: this.isOnline(),
            hostname: ctrl.hostname,
            platform: ctrl.platform,
            defaultCwd: ctrl.cwd,
            capabilities: ctrl.capabilities,
          });
          await this.#startCheck(ws);
          return;
        }
        if (ctrl.type === "log") {
          if (check?.sessionId === ctrl.sessionId) {
            this.#update(ws, { check: { ...check, log: (check.log + ctrl.line).slice(-500) } });
            return;
          }
          const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${ctrl.sessionId}`)[0];
          if (agentWs !== undefined) {
            try {
              agentWs.send(message);
            } catch {
              // Ignore closed agent socket.
            }
          }
          return;
        }
        if (ctrl.type === "close") {
          const reason = ctrl.reason ?? "runner session closed";
          if (check?.sessionId === ctrl.sessionId) {
            await this.#failed(ws, withLog(reason, check.log));
            return;
          }
          const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${ctrl.sessionId}`)[0];
          if (agentWs !== undefined) {
            const agent = readAttachment(agentWs);
            sendAgentClose(agentWs, ctrl.sessionId, 1000, reason);
            if (agent?.role === "agent" && agent.openSentAt !== undefined) {
              await this.#startCheck(ws);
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
      if (check?.sessionId === decoded.sessionId) {
        const output = check.log + new TextDecoder().decode(decoded.payload);
        if (output.includes(`PI-ENV ${check.token}\n`)) {
          this.#update(ws, { check: undefined });
          sendControl(ws, { type: "close", sessionId: check.sessionId, reason: "checked" });
          await this.#proved(ws);
        } else {
          this.#update(ws, { check: { ...check, log: output.slice(-500) } });
        }
        return;
      }
      const agentWs = this.ctx.getWebSockets(`session:${meta.epoch}:${decoded.sessionId}`)[0];
      if (agentWs !== undefined) {
        try {
          agentWs.send(decoded.payload);
        } catch {
          // Ignore closed agent socket.
        }
        const agent = readAttachment(agentWs);
        if (agent?.role === "agent" && agent.openSentAt !== undefined) {
          writeAttachment(agentWs, { ...agent, openSentAt: undefined });
          await this.#proved(ws);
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
      if (message === "ready") {
        const { next, shouldOpen } = agentOnReady(attachment);
        if (!shouldOpen) {
          return;
        }
        const openSentAt = Date.now();
        ws.serializeAttachment({ ...next, openSentAt });
        const { sessionId, token } = attachment;
        try {
          daemon.send(JSON.stringify({ type: "open", sessionId, token }));
        } catch {
          ws.serializeAttachment(attachmentOnClosing(next));
          ws.close(1011, "failed to reach runner daemon");
          return;
        }
        await this.#wakeBy(openSentAt + ANSWER_MS);
      }
      return;
    }
    if (attachment.phase !== "ready") {
      return;
    }
    try {
      daemon.send(encodeRunnerDataFrame(attachment.sessionId, new Uint8Array(message)));
    } catch {
      ws.serializeAttachment(attachmentOnClosing(attachment));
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
    if (attachment === undefined || attachment.phase === "closing") {
      return;
    }
    ws.serializeAttachment(attachmentOnClosing(attachment));
    const meta = this.#meta();
    if (attachment.epoch !== meta.epoch) {
      return;
    }
    if (attachment.role === "daemon") {
      this.#network.disconnect();
      this.#remember(attachment, reason);
      for (const agentWs of this.ctx.getWebSockets(`epoch:${meta.epoch}`)) {
        const info = readAttachment(agentWs);
        if (info?.role === "agent") {
          endAgentSession(agentWs, info.sessionId, 1012, `runner disconnected: ${reason}`);
        }
      }
      await this.#reportPresence(attachment.owner, attachment.runnerId, { online: false });
      return;
    }
    if (attachment.phase !== "ready") {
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

  #remember(info: DaemonAttachment, reason: string): void {
    this.ctx.storage.kv.put("last", {
      reason,
      heardAt: this.#lastHeard(info),
    } satisfies LastDaemon);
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

function withLog(reason: string, log: string): string {
  return log.trim() === "" ? reason : `${reason} (${log.trim()})`;
}

function sendControl(ws: WebSocket, message: RunnerControlMessage): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // A closed socket reports its own end.
  }
}

/** The reason goes in a message of its own, as a close frame holds only 123 bytes of it. */
function sendAgentClose(ws: WebSocket, sessionId: string, code: number, reason: string): void {
  sendControl(ws, { type: "close", sessionId, reason });
  try {
    ws.close(code, closeReason(reason));
  } catch {
    // Ignore already-closed socket.
  }
}

function endAgentSession(ws: WebSocket, sessionId: string, code: number, reason: string): void {
  const info = readAttachment(ws);
  if (info !== undefined) {
    ws.serializeAttachment(attachmentOnClosing(info));
  }
  sendAgentClose(ws, sessionId, code, reason);
}

/** An `undefined` in it would keep `readAttachment` from taking it for JSON. */
function writeAttachment(ws: WebSocket, attachment: SocketAttachment): void {
  ws.serializeAttachment(
    Object.fromEntries(Object.entries(attachment).filter(([, value]) => value !== undefined)),
  );
}

function readHelper(value: unknown): RunnerHelper {
  if (isJsonObject(value)) {
    if (value["kind"] === "works") {
      return { kind: "works" };
    }
    if (value["kind"] === "failing" && typeof value["reason"] === "string") {
      return { kind: "failing", reason: value["reason"] };
    }
  }
  return { kind: "unproven" };
}

function readCheck(value: unknown): HelperCheck | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { sessionId, token, sentAt, log } = value;
  return typeof sessionId === "string" &&
    typeof token === "string" &&
    typeof sentAt === "number" &&
    typeof log === "string"
    ? { sessionId, token, sentAt, log }
    : undefined;
}

function isSessionPhase(value: unknown): value is DaemonSessionPhase {
  return value === "connecting" || value === "ready" || value === "closing";
}

/** Reads a hibernated WebSocket attachment, lazily migrating legacy attachments without an explicit `phase`. */
export function readAttachment(
  ws: Pick<WebSocket, "deserializeAttachment">,
): SocketAttachment | undefined {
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
      const check = readCheck(value["check"]);
      const network = value["network"] === true;
      const connect = value["connect"] === true;
      const rawPhase = value["phase"];
      const phase: DaemonSessionPhase = isSessionPhase(rawPhase)
        ? rawPhase
        : network || connect
          ? "ready"
          : "connecting";
      return {
        role: "daemon",
        phase,
        epoch,
        owner,
        runnerId,
        connectedAt,
        network,
        connect,
        heardAt: typeof value["heardAt"] === "number" ? value["heardAt"] : connectedAt,
        helper: readHelper(value["helper"]),
        isSteady: value["isSteady"] === true,
        ...(check !== undefined && { check }),
        ...(typeof value["checkAt"] === "number" && { checkAt: value["checkAt"] }),
        ...(typeof tokenHash === "string" && tokenHash !== "" && { tokenHash }),
      };
    }
  }
  if (role === "agent") {
    const sessionId = value["sessionId"];
    const token = value["token"];
    const rawPhase = value["phase"];
    const opened = value["opened"];
    const phase: AgentSessionPhase | undefined = isSessionPhase(rawPhase)
      ? rawPhase
      : typeof opened === "boolean"
        ? opened
          ? "ready"
          : "connecting"
        : undefined;
    if (typeof sessionId === "string" && typeof token === "string" && phase !== undefined) {
      return {
        role: "agent",
        phase,
        epoch,
        sessionId,
        token,
        ...(typeof value["openSentAt"] === "number" && { openSentAt: value["openSentAt"] }),
      };
    }
  }
  return undefined;
}
