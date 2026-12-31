import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fake } from "./node-worker.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  exports: {},
}));

import {
  INITIAL_SPEECH_PHASE,
  recoverSpeechPhase,
  Speech,
  transitionSpeech,
} from "../src/speech.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Speech startup state machine", () => {
  it("tracks stopped -> starting -> polling -> ready and recovers only when running with a persisted token", () => {
    expect(recoverSpeechPhase(false, "tok")).toEqual(INITIAL_SPEECH_PHASE);
    expect(recoverSpeechPhase(true, undefined)).toEqual(INITIAL_SPEECH_PHASE);
    expect(recoverSpeechPhase(true, "tok")).toEqual({ kind: "ready", token: "tok", lastTouch: 0 });

    let phase = transitionSpeech(INITIAL_SPEECH_PHASE, {
      kind: "beginStart",
      token: "tok-1",
      now: 1000,
    });
    expect(phase).toEqual({ kind: "starting", token: "tok-1", startedAt: 1000 });

    phase = transitionSpeech(phase, { kind: "containerStarted", now: 1200, timeoutMs: 30_000 });
    expect(phase).toEqual({
      kind: "polling",
      token: "tok-1",
      startedAt: 1000,
      deadline: 31_200,
    });

    phase = transitionSpeech(phase, { kind: "healthPassed", now: 1500 });
    expect(phase).toEqual({ kind: "ready", token: "tok-1", lastTouch: 1500 });

    phase = transitionSpeech(phase, { kind: "touched", now: 65_000 });
    expect(phase).toEqual({ kind: "ready", token: "tok-1", lastTouch: 65_000 });

    phase = transitionSpeech(phase, { kind: "reconcile", running: false, persistedToken: "tok-1" });
    expect(phase).toEqual(INITIAL_SPEECH_PHASE);
  });

  it("transitions to failed on startup or polling failure and allows a fresh restart", () => {
    const starting = transitionSpeech(INITIAL_SPEECH_PHASE, {
      kind: "beginStart",
      token: "tok-1",
      now: 100,
    });
    const polling = transitionSpeech(starting, {
      kind: "containerStarted",
      now: 150,
      timeoutMs: 30_000,
    });
    const failed = transitionSpeech(polling, {
      kind: "startFailed",
      error: "Speech server did not start in time.",
    });
    expect(failed).toEqual({ kind: "failed", error: "Speech server did not start in time." });
    expect(transitionSpeech(failed, { kind: "reconcile", running: false })).toEqual(failed);

    const restarted = transitionSpeech(failed, {
      kind: "beginStart",
      token: "tok-2",
      now: 40_000,
    });
    expect(restarted).toEqual({ kind: "starting", token: "tok-2", startedAt: 40_000 });
  });
});

function makeSpeech(options: {
  health: (attempt: number, kv: Map<string, string>) => Promise<Response>;
  destroyFails?: boolean;
}) {
  const kv = new Map<string, string>();
  let running = false;
  let starts = 0;
  let destroys = 0;
  let healthChecks = 0;
  let activeToken: string | undefined;

  const container = {
    get running() {
      return running;
    },
    images: { speech: "speech-image" },
    start: vi.fn((init: { env?: Record<string, string> }) => {
      starts++;
      running = true;
      activeToken = init.env?.["VOICE_TOKEN"];
    }),
    destroy: vi.fn(async () => {
      destroys++;
      if (options.destroyFails) {
        throw new Error("destroy failed");
      }
      running = false;
      activeToken = undefined;
    }),
    setInactivityTimeout: vi.fn(async () => {}),
    getTcpPort: () => ({
      fetch: vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/health")) {
          healthChecks++;
          return options.health(healthChecks, kv);
        }
        const auth = new Headers(init?.headers).get("authorization");
        if (auth !== `Bearer ${activeToken}`) {
          return new Response("unauthorized", { status: 401 });
        }
        return Response.json({ voices: ["supertonic-F2"] });
      }),
    }),
  };

  const ctx = fake<DurableObjectState>({
    container,
    storage: {
      kv: {
        get: (key: string) => kv.get(key),
        put: (key: string, value: string) => {
          kv.set(key, value);
        },
        delete: (key: string) => kv.delete(key),
      },
    },
    blockConcurrencyWhile: (run: () => Promise<void>) => run(),
  });
  const speech = new Speech(ctx, fake<Env>({ SPEECH_IDLE_MS: 60_000 }));
  return {
    speech,
    kv,
    container,
    stats: () => ({ running, starts, destroys, healthChecks, activeToken }),
  };
}

describe("Speech DO startup and health polling", () => {
  it("does not persist the KV token before /health passes, cleans up on timeout, and restarts cleanly on the next request", async () => {
    vi.useFakeTimers();
    let healthy = false;
    let sawTokenDuringHealth = false;
    const harness = makeSpeech({
      health: async (_attempt, kv) => {
        if (kv.has("token")) {
          sawTokenDuringHealth = true;
        }
        return healthy
          ? new Response("ok", { status: 200 })
          : new Response("booting", { status: 503 });
      },
    });

    const firstReq = harness.speech.fetch(new Request("https://speech.internal/voices"));
    await vi.advanceTimersByTimeAsync(31_000);
    const firstRes = await firstReq;

    expect(firstRes.status).toBe(503);
    expect(await firstRes.json()).toEqual({ error: "Speech server did not start in time." });
    expect(sawTokenDuringHealth).toBe(false);
    expect(harness.kv.has("token")).toBe(false);
    expect(harness.stats().running).toBe(false);
    expect(harness.stats().destroys).toBe(1);

    healthy = true;
    const secondRes = await harness.speech.fetch(new Request("https://speech.internal/voices"));
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toEqual({ voices: ["supertonic-F2"] });
    expect(harness.kv.get("token")).toBe(harness.stats().activeToken);
    expect(harness.stats().starts).toBe(2);
  });

  it("still refuses to treat an unhealthy container as ready if destroy fails after timeout", async () => {
    vi.useFakeTimers();
    let healthy = false;
    const harness = makeSpeech({
      destroyFails: true,
      health: async () =>
        healthy ? new Response("ok", { status: 200 }) : new Response("booting", { status: 503 }),
    });

    const firstReq = harness.speech.fetch(new Request("https://speech.internal/voices"));
    await vi.advanceTimersByTimeAsync(31_000);
    const firstRes = await firstReq;

    expect(firstRes.status).toBe(503);
    expect(harness.stats().running).toBe(true);
    expect(harness.kv.has("token")).toBe(false);

    // Next request must NOT treat the running-without-token container as ready; it tries to destroy and restart.
    healthy = true;
    const secondRes = await harness.speech.fetch(new Request("https://speech.internal/voices"));
    expect(secondRes.status).toBe(503);
    expect(harness.stats().destroys).toBe(2);
  });

  it("coalesces concurrent requests during startup and serves all once healthy", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const harness = makeSpeech({
      health: async () => {
        attempts++;
        return attempts >= 3
          ? new Response("ok", { status: 200 })
          : new Response("booting", { status: 503 });
      },
    });

    const [a, b] = [
      harness.speech.fetch(new Request("https://speech.internal/voices")),
      harness.speech.fetch(new Request("https://speech.internal/voices")),
    ];
    await vi.advanceTimersByTimeAsync(1000);
    const [resA, resB] = await Promise.all([a, b]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(harness.stats().starts).toBe(1);
    expect(harness.kv.get("token")).toBe(harness.stats().activeToken);
  });
});
