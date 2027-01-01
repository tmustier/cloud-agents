import { createHash } from "node:crypto";
import { DurableObject, exports } from "cloudflare:workers";
import { joinSockets } from "./join-sockets";
import { isAccessConfigured } from "./pairing";
import { formatError } from "./parse";
import { missingMethod } from "./session-queries";
import { filterRoomCommand, parseSampleRequest, parseSilence } from "./speech-protocol";
import { REVISION } from "./revision";

export {
  DEFAULT_LANGUAGE,
  DEFAULT_PAUSE,
  DEFAULT_SPEED,
  DEFAULT_VOICE,
  filterRoomCommand,
  parseSampleRequest,
  parseSilence,
  parseVoiceLanguage,
  voiceSectionText,
} from "./speech-protocol";

const PORT = 8000;
const MAX_CLIENT_BYTES = 64 * 1024;
const SESSION_POLL_MS = 15_000;
// agent-default (not a user rule): 2026-12-28 — container start and HTTP server bind timeout.
const READY_TIMEOUT_MS = 30_000;
const READY_POLL_MS = 250;
// agent-default (not a user rule): 2026-12-28 — 1 vCPU + 6 GiB RAM gives 12-18x real-time on AVX-512 VNNI.
const INSTANCE = "standard-2";

/** Room name matching pi-speech's `^p2-[A-Za-z0-9_-]{3,160}$`. */
export function roomName(owner: string, agentId: string): string {
  const hash = createHash("sha256").update(`${owner}/${agentId}`).digest("hex").slice(0, 40);
  return `p2-ca-${hash}`;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type SpeechPhase =
  | { readonly kind: "stopped" }
  | { readonly kind: "starting"; readonly token: string; readonly startedAt: number }
  | {
      readonly kind: "polling";
      readonly token: string;
      readonly startedAt: number;
      readonly deadline: number;
    }
  | { readonly kind: "ready"; readonly token: string; readonly lastTouch: number }
  | { readonly kind: "failed"; readonly error: string };

export type SpeechEvent =
  | { readonly kind: "beginStart"; readonly token: string; readonly now: number }
  | { readonly kind: "containerStarted"; readonly now: number; readonly timeoutMs: number }
  | { readonly kind: "healthPassed"; readonly now: number }
  | { readonly kind: "startFailed"; readonly error: string }
  | { readonly kind: "touched"; readonly now: number }
  | { readonly kind: "reconcile"; readonly running: boolean; readonly persistedToken?: string };

export const INITIAL_SPEECH_PHASE: SpeechPhase = { kind: "stopped" };

/** Reconstructs the speech container phase after a DO restart from live container state and KV. */
export function recoverSpeechPhase(
  running: boolean,
  persistedToken: string | undefined,
): SpeechPhase {
  return running && persistedToken !== undefined
    ? { kind: "ready", token: persistedToken, lastTouch: 0 }
    : INITIAL_SPEECH_PHASE;
}

/** Pure transition function for Speech container startup, health polling, readiness, and failure. */
export function transitionSpeech(state: SpeechPhase, event: SpeechEvent): SpeechPhase {
  switch (event.kind) {
    case "beginStart":
      return { kind: "starting", token: event.token, startedAt: event.now };
    case "containerStarted":
      if (state.kind !== "starting") {
        return state;
      }
      return {
        kind: "polling",
        token: state.token,
        startedAt: state.startedAt,
        deadline: event.now + event.timeoutMs,
      };
    case "healthPassed":
      if (state.kind !== "polling") {
        return state;
      }
      return { kind: "ready", token: state.token, lastTouch: event.now };
    case "startFailed":
      if (state.kind !== "starting" && state.kind !== "polling") {
        return state;
      }
      return { kind: "failed", error: event.error };
    case "touched":
      if (state.kind !== "ready") {
        return state;
      }
      return { ...state, lastTouch: event.now };
    case "reconcile":
      if (state.kind === "starting" || state.kind === "polling") {
        return state;
      }
      if (event.running && event.persistedToken !== undefined) {
        return state.kind === "ready" && state.token === event.persistedToken
          ? state
          : { kind: "ready", token: event.persistedToken, lastTouch: 0 };
      }
      return state.kind === "failed" ? state : INITIAL_SPEECH_PHASE;
  }
}

/** Shared pi-speech container DO: serves STT/TTS rooms, voice list and voice samples. */
export class Speech extends DurableObject<Env> {
  #phase: SpeechPhase = INITIAL_SPEECH_PHASE;
  #starting?: Promise<string>;

  /** The build this object runs, which may lag behind the Worker's for a while after a deploy. */
  revision(): string {
    return REVISION;
  }
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { container } = ctx;
    if (container?.running === true) {
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(env.SPEECH_IDLE_MS));
    }
  }

  #container(): Container {
    const { container } = this.ctx;
    if (container === undefined) {
      throw new Error("Voice requires the speech container, unavailable offline.");
    }
    return container;
  }

  #touch(): void {
    if (this.#phase.kind !== "ready") {
      return;
    }
    const now = Date.now();
    if (now - this.#phase.lastTouch < 60_000) {
      return;
    }
    this.#phase = transitionSpeech(this.#phase, { kind: "touched", now });
    const { container } = this.ctx;
    if (container?.running === true) {
      void container.setInactivityTimeout(this.env.SPEECH_IDLE_MS).catch(() => {});
    }
  }

  async #ensureStarted(): Promise<string> {
    if (this.#starting !== undefined) {
      return this.#starting;
    }
    const container = this.#container();
    const existingToken = this.ctx.storage.kv.get<string>("token");
    this.#phase = transitionSpeech(this.#phase, {
      kind: "reconcile",
      running: container.running,
      ...(existingToken !== undefined && { persistedToken: existingToken }),
    });
    if (this.#phase.kind === "ready") {
      this.#touch();
      return this.#phase.token;
    }
    this.#starting = this.#startContainer(container).finally(() => {
      this.#starting = undefined;
    });
    return this.#starting;
  }

  async #startContainer(container: Container): Promise<string> {
    this.ctx.storage.kv.delete("token");
    if (container.running) {
      await container.destroy("restarting speech server with fresh token");
    }
    const image = container.images["speech"];
    if (image === undefined) {
      throw new Error("The speech image is not bound");
    }
    const token = randomToken();
    this.#phase = transitionSpeech(this.#phase, {
      kind: "beginStart",
      token,
      now: Date.now(),
    });
    try {
      container.start({
        instance: INSTANCE,
        image,
        enableInternet: false,
        env: {
          HOST: "0.0.0.0",
          PORT: String(PORT),
          VOICE_TOKEN: token,
        },
      });
      await container.setInactivityTimeout(this.env.SPEECH_IDLE_MS);
      this.#phase = transitionSpeech(this.#phase, {
        kind: "containerStarted",
        now: Date.now(),
        timeoutMs: READY_TIMEOUT_MS,
      });
      while (this.#phase.kind === "polling" && Date.now() < this.#phase.deadline) {
        try {
          const res = await container.getTcpPort(PORT).fetch(`http://127.0.0.1:${PORT}/health`);
          if (res.ok) {
            this.ctx.storage.kv.put("token", token);
            this.#phase = transitionSpeech(this.#phase, {
              kind: "healthPassed",
              now: Date.now(),
            });
            return token;
          }
        } catch {
          // Container is still booting its HTTP listener.
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, READY_POLL_MS);
        });
      }
      throw new Error("Speech server did not start in time.");
    } catch (error) {
      this.ctx.storage.kv.delete("token");
      this.#phase = transitionSpeech(this.#phase, {
        kind: "startFailed",
        error: formatError(error),
      });
      if (container.running) {
        await container.destroy("speech server failed to start").catch(() => {});
      }
      throw error;
    }
  }

  async #isWebSessionActive(sessionId: string): Promise<boolean> {
    if (isAccessConfigured(this.env)) {
      return false;
    }
    try {
      return await exports.Directory.getByName("directory").isWebSessionActive(sessionId);
    } catch (error: unknown) {
      if (missingMethod(error, "isWebSessionActive")) {
        return true;
      }
      return false;
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const isSample = url.pathname === "/sample" && request.method === "POST";
    const sample = isSample
      ? parseSampleRequest(await request.json().catch(() => undefined))
      : undefined;
    if (isSample && sample === undefined) {
      return Response.json({ error: "Invalid voice sample request." }, { status: 400 });
    }
    const isRoom =
      url.pathname === "/room" && request.headers.get("upgrade")?.toLowerCase() === "websocket";
    const room = isRoom ? (request.headers.get("x-room") ?? "") : "";
    const participantId = isRoom ? (request.headers.get("x-participant-id") ?? "") : "";
    const participantName = isRoom
      ? (request.headers.get("x-participant-name-encoded") ??
        encodeURIComponent(request.headers.get("x-participant-name") ?? participantId))
      : "";
    const sessionId = isRoom ? (request.headers.get("x-web-session-id") ?? undefined) : undefined;
    if (isRoom && (!/^p2-[A-Za-z0-9_-]{3,160}$/.test(room) || participantId === "")) {
      return Response.json({ error: "Invalid voice room parameters." }, { status: 400 });
    }
    if (this.ctx.container === undefined) {
      return Response.json(
        { error: "Voice requires the speech container, unavailable offline." },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    if (isRoom && sessionId !== undefined) {
      const [sessionActive, startedToken] = await Promise.all([
        this.#isWebSessionActive(sessionId),
        this.#ensureStarted().then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ]);
      if (!sessionActive) {
        return Response.json({ error: "session revoked" }, { status: 401 });
      }
      if (!startedToken.ok) {
        return Response.json(
          { error: formatError(startedToken.error) },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      return this.#connectRoom(
        url,
        startedToken.value,
        room,
        participantId,
        participantName,
        sessionId,
      );
    }
    let token: string;
    try {
      token = await this.#ensureStarted();
    } catch (error) {
      return Response.json(
        { error: formatError(error) },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    const port = this.#container().getTcpPort(PORT);
    if (url.pathname === "/voices" && request.method === "GET") {
      const response = await port.fetch(`http://127.0.0.1:${PORT}/voices`, {
        headers: { authorization: `Bearer ${token}` },
      });
      return new Response(response.body, {
        status: response.status,
        headers: {
          "content-type": response.headers.get("content-type") ?? "application/json",
          "cache-control": "no-store",
        },
      });
    }
    if (sample !== undefined) {
      const response = await port.fetch(`http://127.0.0.1:${PORT}/speak`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(sample),
      });
      if (!response.ok) {
        return Response.json({ error: "Could not synthesize voice sample." }, { status: 502 });
      }
      return new Response(response.body, {
        status: 200,
        headers: { "content-type": "audio/wav", "cache-control": "no-store" },
      });
    }
    if (isRoom) {
      return this.#connectRoom(url, token, room, participantId, participantName, sessionId);
    }
    return Response.json({ error: "not found" }, { status: 404 });
  }

  async #connectRoom(
    url: URL,
    token: string,
    room: string,
    participantId: string,
    participantName: string,
    sessionId: string | undefined,
  ): Promise<Response> {
    const port = this.#container().getTcpPort(PORT);
    const silence = parseSilence(url.searchParams.get("silence"));
    const upstreamUrl =
      silence === undefined
        ? `http://127.0.0.1:${PORT}/room`
        : `http://127.0.0.1:${PORT}/room?silence=${silence}`;
    const upstreamResponse = await port.fetch(upstreamUrl, {
      headers: {
        upgrade: "websocket",
        authorization: `Bearer ${token}`,
        "x-room": room,
        "x-participant-id": participantId,
        "x-participant-name": participantName,
        "x-participant-role": "owner",
      },
    });
    const upstream = upstreamResponse.webSocket;
    if (upstream === null) {
      return Response.json(
        { error: "Speech server refused the voice room connection." },
        { status: 502 },
      );
    }
    const { 0: client, 1: server } = new WebSocketPair();
    let lastSessionCheck = Date.now();
    let sessionPoll: ReturnType<typeof setInterval> | undefined;
    const stopPoll = () => {
      if (sessionPoll !== undefined) {
        clearInterval(sessionPoll);
        sessionPoll = undefined;
      }
    };
    const closeIfRevoked = async () => {
      if (sessionId === undefined) {
        return;
      }
      if (!(await this.#isWebSessionActive(sessionId))) {
        stopPoll();
        try {
          server.close(1008, "session revoked");
        } catch {
          // Ignore already-closed socket.
        }
        try {
          upstream.close(1000, "session revoked");
        } catch {
          // Ignore already-closed socket.
        }
      }
    };
    if (sessionId !== undefined) {
      sessionPoll = setInterval(() => {
        lastSessionCheck = Date.now();
        void closeIfRevoked();
      }, SESSION_POLL_MS);
    }
    this.ctx.waitUntil(
      joinSockets(server, upstream, (frame) => {
        this.#touch();
        if (sessionId !== undefined && Date.now() - lastSessionCheck >= 3000) {
          lastSessionCheck = Date.now();
          void closeIfRevoked();
        }
        if (typeof frame === "string") {
          return filterRoomCommand(frame);
        }
        return frame.byteLength <= MAX_CLIENT_BYTES ? frame : undefined;
      }).finally(stopPoll),
    );
    return new Response(null, { status: 101, webSocket: client });
  }
}
