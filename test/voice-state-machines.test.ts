import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { liveDictation } from "../web/dictation.ts";
import { MicLease } from "../web/microphone-owner.ts";
import { microphone } from "../web/microphone.ts";
import { READ_ALOUD_POLL_MS, startReadAloudSession } from "../web/read-aloud-session.ts";
import type { ReadAloudPhase } from "../web/read-aloud-session.ts";
import { hear } from "../web/spoken.ts";
import { VoiceReplies } from "../web/voice-replies.ts";
import { BargeInDetector } from "../web/voice/barge-in.ts";
import {
  CANDIDATE_START_MS,
  FINAL_SETTLE_MS,
  Interruption,
  MAX_PENDING_UTTERANCES,
  UTTERANCE_TIMEOUT_MS,
} from "../web/voice/interruption.ts";
import { SpeechPlayback } from "../web/voice/playback.ts";
import { defaultVoicePrefs } from "../web/voice/prefs.ts";
import { SpeechSession } from "../web/voice/speech-session.ts";

type FakeAudioState = "running" | "suspended" | "closed";

function stubSimpleNode() {
  return {
    connect() {},
    disconnect() {},
    gain: { value: 0 },
    onaudioprocess: null,
  };
}

function stubWorkletAudio(options?: { addModuleError?: Error; state?: FakeAudioState }) {
  let contextClosed = false;
  let portClosed = false;
  let tapDisconnected = false;
  let sourceDisconnected = false;
  const initialState: FakeAudioState = options?.state ?? "running";

  class FakeAudioContext {
    sampleRate = 24_000;
    get state(): FakeAudioState {
      return contextClosed ? "closed" : initialState;
    }
    audioWorklet = {
      addModule: vi.fn(async () => {
        if (options?.addModuleError) {
          throw options.addModuleError;
        }
      }),
    };
    resume = vi.fn(async () => {});
    close = vi.fn(async () => {
      contextClosed = true;
    });
    createMediaStreamSource = vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(() => {
        sourceDisconnected = true;
      }),
    }));
  }

  class FakeAudioWorkletNode {
    onprocessorerror: (() => void) | null = null;
    port = {
      onmessage: null as ((event: { data: Float32Array }) => void) | null,
      close: vi.fn(() => {
        portClosed = true;
      }),
    };
    disconnect = vi.fn(() => {
      tapDisconnected = true;
    });
  }

  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);
  return {
    isContextClosed: () => contextClosed,
    isPortClosed: () => portClosed,
    isTapDisconnected: () => tapDisconnected,
    isSourceDisconnected: () => sourceDisconnected,
  };
}

function stubPlaybackAudio(options?: {
  stopThrows?: boolean;
  disconnectThrows?: boolean;
  contextState?: FakeAudioState;
}) {
  let nodesDisconnected = 0;
  let sourcesStopped = 0;
  const node = () => ({
    connect() {},
    disconnect() {
      nodesDisconnected += 1;
      if (options?.disconnectThrows) {
        throw new Error("disconnect failed");
      }
    },
    gain: {},
    frequency: {},
    Q: {},
    threshold: {},
    knee: {},
    ratio: {},
    attack: {},
    release: {},
  });

  class FakeSource {
    onended: (() => void) | null = null;
    buffer: unknown;
    connect() {}
    start() {}
    stop() {
      sourcesStopped += 1;
      if (options?.stopThrows) {
        throw new DOMException("already stopped", "InvalidStateError");
      }
    }
    disconnect() {
      if (options?.disconnectThrows) {
        throw new Error("disconnect failed");
      }
    }
  }

  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      sampleRate = 24_000;
      state: FakeAudioState = options?.contextState ?? "running";
      onstatechange: (() => void) | null = null;
      createGain = node;
      createScriptProcessor = node;
      createBiquadFilter = node;
      createDynamicsCompressor = node;
      createAnalyser = () => ({ ...node(), fftSize: 512, getByteTimeDomainData() {} });
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createBuffer(_ch: number, len: number, rate: number) {
        return { getChannelData: () => new Float32Array(len), duration: len / rate };
      }
      createBufferSource() {
        return new FakeSource();
      }
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return {
    getNodesDisconnected: () => nodesDisconnected,
    getSourcesStopped: () => sourcesStopped,
  };
}

function setupSession(
  sendImpl: (text: string, key: string, signal?: AbortSignal) => Promise<void>,
) {
  const sockets: Array<{
    readyState: number;
    sent: Array<string>;
    listeners: Map<string, Array<(event: unknown) => void>>;
    close: ReturnType<typeof vi.fn>;
    emit: (type: string, event?: unknown) => void;
  }> = [];

  class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    binaryType = "";
    sent: Array<string> = [];
    listeners = new Map<string, Array<(event: unknown) => void>>();
    close = vi.fn();
    constructor() {
      sockets.push(this);
    }
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    send(data: string) {
      this.sent.push(data);
    }
    emit(type: string, event: unknown = {}) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn(event);
      }
    }
  }

  const track = {
    readyState: "live",
    muted: false,
    stop: vi.fn(),
    addEventListener: vi.fn(),
  };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      enumerateDevices: vi.fn(async () => []),
      getUserMedia: vi.fn(async () => stream),
    },
  });
  vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn() });
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      sampleRate = 24_000;
      addEventListener = vi.fn();
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createGain = stubSimpleNode;
      createScriptProcessor = stubSimpleNode;
      createMediaStreamSource = stubSimpleNode;
      createBuffer = () => ({ getChannelData: () => new Float32Array(1), duration: 0.01 });
      createBufferSource = () => ({ connect() {}, start() {}, buffer: null });
      destination = {};
    },
  );

  const stopAgent = vi.fn(async () => {});
  const onState = vi.fn();
  const session = new SpeechSession(
    defaultVoicePrefs(),
    {
      roomUrl: () => "wss://voice.example/room",
      setVoiceMode: vi.fn(async () => {}),
      send: sendImpl,
      stopAgent,
      onState,
      onLevel: vi.fn(),
    },
    0,
  );
  return { session, sockets, stopAgent, onState };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MicLease (verified bug #1: re-entrancy & observer leaks)", () => {
  it("lets a re-entrant acquire inside onLost win cleanly without leaking observers", () => {
    const lease = new MicLease<string>();
    let attached = 0;
    const attach = () => {
      attached += 1;
      return () => {
        attached -= 1;
      };
    };

    const lostA = vi.fn(() => {
      const releaseC = lease.acquire("C", () => true, vi.fn(), attach);
      expect(releaseC).toBeDefined();
    });

    const releaseA = lease.acquire("A", () => true, lostA, attach);
    expect(releaseA).toBeDefined();
    expect(lease.state.phase).toBe("owned");
    expect(attached).toBe(1);

    const lostB = vi.fn();
    const releaseB = lease.acquire("B", () => true, lostB, attach);
    expect(lostA).toHaveBeenCalledOnce();
    expect(releaseB).toBeUndefined();
    expect(lostB).not.toHaveBeenCalled();
    expect(lease.state.phase).toBe("owned");
    if (lease.state.phase === "owned") {
      expect(lease.state.owner.place).toBe("C");
    }
    expect(attached).toBe(1);

    releaseA?.();
    expect(attached).toBe(1);
    expect(lease.state.phase).toBe("owned");

    lease.stopIfPlace("C");
    expect(attached).toBe(0);
    expect(lease.state).toEqual({ phase: "idle" });
  });
});

describe("microphone AudioWorklet tap teardown", () => {
  it("tears down AudioContext and worklet if signal aborts before caller calls close()", async () => {
    const spies = stubWorkletAudio();
    const controller = new AbortController();
    const tap = await microphone(controller.signal, vi.fn());
    expect(tap).toBeDefined();
    tap?.connect(new EventTarget());

    controller.abort();
    expect(spies.isContextClosed()).toBe(true);
    expect(spies.isPortClosed()).toBe(true);
    expect(spies.isTapDisconnected()).toBe(true);
    expect(spies.isSourceDisconnected()).toBe(true);
    expect(tap?.close()).toBe(false);
  });

  it("closes AudioContext when addModule throws", async () => {
    const spies = stubWorkletAudio({ addModuleError: new Error("module failed") });
    const tap = await microphone(new AbortController().signal, vi.fn());
    expect(tap).toBeUndefined();
    expect(spies.isContextClosed()).toBe(true);
  });
});

describe("SpeechPlayback (verified bug #3: safe teardown & zero-chunk watchdog)", () => {
  it("cleans up all sources and audio nodes even when stopSource throws", () => {
    const spies = stubPlaybackAudio({ stopThrows: true, disconnectThrows: true });
    const changes: Array<boolean> = [];
    const playback = new SpeechPlayback({
      setMicInputBlockedUntil: vi.fn(),
      onSpeakingChange: (s) => changes.push(s),
      onPlaybackAudio: vi.fn(),
      onLevel: vi.fn(),
      onStalled: vi.fn(),
      onContextState: vi.fn(),
    });

    playback.startPcmStream();
    expect(playback.phase).toBe("buffering");
    playback.pushPcmAudio("s1", new Uint8Array([0, 1, 2, 3]), 24_000);
    playback.pushPcmAudio("s2", new Uint8Array([0, 1, 2, 3]), 24_000);
    expect(playback.phase).toBe("speaking");

    expect(() => playback.cancelSpeech()).not.toThrow();
    expect(spies.getSourcesStopped()).toBe(2);
    expect(spies.getNodesDisconnected()).toBe(6);
    expect(playback.phase).toBe("idle");
    expect(playback.speaking).toBe(false);
    expect(changes).toEqual([true, false]);
    playback.close();
    expect(playback.phase).toBe("stopped");
  });

  it("arms watchdog on zero-chunk streams and detects stalled suspended AudioContext", () => {
    vi.useFakeTimers();
    stubPlaybackAudio({ contextState: "suspended" });
    const onStalled = vi.fn();
    const changes: Array<boolean> = [];
    const playback = new SpeechPlayback({
      setMicInputBlockedUntil: vi.fn(),
      onSpeakingChange: (s) => changes.push(s),
      onPlaybackAudio: vi.fn(),
      onLevel: vi.fn(),
      onStalled,
      onContextState: vi.fn(),
    });

    playback.startPcmStream();
    expect(playback.phase).toBe("buffering");
    expect(playback.speaking).toBe(true);

    vi.advanceTimersByTime(2500);
    expect(onStalled).toHaveBeenCalledOnce();
    expect(playback.phase).toBe("idle");
    expect(playback.speaking).toBe(false);
    expect(changes).toEqual([true, false]);
    playback.close();
  });

  it("completes immediately when finishPcmStream is called with zero chunks", () => {
    stubPlaybackAudio({ contextState: "running" });
    const changes: Array<boolean> = [];
    const playback = new SpeechPlayback({
      setMicInputBlockedUntil: vi.fn(),
      onSpeakingChange: (s) => changes.push(s),
      onPlaybackAudio: vi.fn(),
      onLevel: vi.fn(),
      onStalled: vi.fn(),
      onContextState: vi.fn(),
    });

    playback.startPcmStream();
    expect(playback.phase).toBe("buffering");
    playback.finishPcmStream();
    expect(playback.phase).toBe("idle");
    expect(playback.speaking).toBe(false);
    expect(changes).toEqual([true, false]);
    playback.close();
  });
});

describe("BargeInDetector (verified bug #4: phase exit resets consecutiveFrames)", () => {
  it("resets consecutiveFrames when leaving speaking without resetStreaming()", () => {
    const detector = new BargeInDetector(16_000, 0.62, 5);
    const loud = new Float32Array(1024).fill(0.5);
    const quiet = new Float32Array(1024).fill(0.0001);
    const pcm = new Int16Array(341).fill(1000);

    for (let i = 0; i < 10; i++) {
      detector.observeMic(quiet, 48_000, pcm, "listening", false);
    }
    expect(detector.state).toEqual({ mode: "idle", phase: "listening" });

    for (let i = 0; i < 4; i++) {
      const result = detector.observeMic(loud, 48_000, pcm, "speaking", true);
      expect(result.triggered).toBe(false);
    }
    expect(detector.state).toEqual({ mode: "monitoring", phase: "speaking", consecutiveFrames: 4 });

    detector.observeMic(quiet, 48_000, pcm, "listening", false);
    expect(detector.state).toEqual({ mode: "idle", phase: "listening" });

    const nextTurn = detector.observeMic(loud, 48_000, pcm, "speaking", true);
    expect(nextTurn.triggered).toBe(false);
    expect(detector.state).toEqual({ mode: "monitoring", phase: "speaking", consecutiveFrames: 1 });
  });
});

describe("Interruption (verified bug #5: bounded & recoverable turn settlement)", () => {
  it("recovers from a missing server final via tick() instead of trapping held speech forever", () => {
    let now = 1000;
    const dropStream = vi.fn();
    const interruption = new Interruption({
      state: () => ({ busy: false, speaking: false, said: () => [] }),
      cutSpeech: vi.fn(),
      stopRun: vi.fn(),
      dropStream,
      now: () => now,
    });

    expect(interruption.state).toBe("idle");
    interruption.speechStart();
    expect(interruption.state).toBe("listening");
    now += 200;
    interruption.speechStart();
    expect(interruption.pendingUtterances).toBe(2);

    const first = interruption.final("first part");
    expect(first.text).toBeUndefined();
    expect(interruption.state).toBe("held");

    interruption.speechEnd();
    now += FINAL_SETTLE_MS;
    const flushed = interruption.tick();
    expect(flushed.text).toBe("first part");
    expect(interruption.state).toBe("idle");
    expect(interruption.pendingUtterances).toBe(0);

    interruption.speechStart();
    expect(interruption.final("second turn").text).toBe("second turn");
    expect(interruption.state).toBe("idle");
  });

  it("bounds pending utterances and transitions through all explicit states", () => {
    let now = 0;
    const dropStream = vi.fn();
    const interruption = new Interruption({
      state: () => ({ busy: true, speaking: true, said: () => ["hello world"] }),
      cutSpeech: vi.fn(),
      stopRun: vi.fn(),
      dropStream,
      now: () => now,
    });

    expect(interruption.state).toBe("idle");
    interruption.trigger();
    expect(interruption.state).toBe("candidate");

    now += CANDIDATE_START_MS;
    interruption.tick();
    expect(interruption.state).toBe("idle");
    expect(dropStream).toHaveBeenCalledOnce();

    interruption.trigger();
    interruption.speechStart();
    expect(interruption.state).toBe("confirming");
    interruption.interim("check the tests");
    expect(interruption.state).toBe("listening");

    for (let i = 0; i < 5; i++) {
      now += 100;
      interruption.speechStart();
    }
    expect(interruption.pendingUtterances).toBe(MAX_PENDING_UTTERANCES);

    now += UTTERANCE_TIMEOUT_MS;
    interruption.tick();
    expect(interruption.pendingUtterances).toBe(0);
    expect(interruption.state).toBe("idle");
  });
});

describe("SpeechSession (verified bug #2: mute flush & stop send cancellation)", () => {
  it("flushes held speech on setMuted(true) instead of silently discarding it", async () => {
    const sent: Array<string> = [];
    const { session, sockets } = setupSession(async (text) => {
      sent.push(text);
    });

    await session.start();
    const ws = sockets[0];
    expect(ws).toBeDefined();
    ws?.emit("open");
    expect(session.lifecycle).toBe("connected");

    ws?.emit("message", { data: JSON.stringify({ type: "speech_start" }) });
    ws?.emit("message", { data: JSON.stringify({ type: "speech_start" }) });
    ws?.emit("message", { data: JSON.stringify({ type: "final", text: "deploy the fix" }) });
    await Promise.resolve();
    expect(sent).toEqual([]);

    const flushed = session.setMuted(true);
    expect(flushed?.text).toBe("deploy the fix");
    await vi.waitFor(() => expect(sent).toEqual(["deploy the fix"]));
    session.stop();
    expect(session.lifecycle).toBe("stopped");
  });

  it("cancels queued and in-flight sends cleanly on stop()", async () => {
    const firstSend = Promise.withResolvers<void>();
    const signals: Array<AbortSignal | undefined> = [];
    const send = vi.fn(async (_text: string, _key: string, signal?: AbortSignal) => {
      signals.push(signal);
      if (signals.length === 1) {
        await firstSend.promise;
      }
    });
    const { session, sockets } = setupSession(send);

    await session.start();
    const ws = sockets[0];
    ws?.emit("open");

    ws?.emit("message", { data: JSON.stringify({ type: "speech_start" }) });
    ws?.emit("message", { data: JSON.stringify({ type: "final", text: "first" }) });
    ws?.emit("message", { data: JSON.stringify({ type: "speech_start" }) });
    ws?.emit("message", { data: JSON.stringify({ type: "final", text: "second" }) });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    session.stop();
    expect(signals[0]?.aborted).toBe(true);
    firstSend.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Item 3 fixes (VoiceReplies, spoken, dictation, read-aloud)", () => {
  it("VoiceReplies preserves #active on unrelated user messages and clears on withdrawn active message", () => {
    const replies = new VoiceReplies();
    const call = new AbortController();
    const activeReply = vi.fn();
    replies.watch("voice-1", activeReply, call.signal);
    expect(replies.phase).toBe("waiting");

    replies.read([
      { id: 1, messageId: "voice-1", role: "user", parts: [{ type: "text", text: "Hi" }] },
      {
        id: 2,
        messageId: "sched-1",
        role: "user",
        source: "schedule",
        parts: [{ type: "text", text: "Cron" }],
      },
      { id: 3, messageId: "typed-1", role: "user", parts: [{ type: "text", text: "Typed" }] },
      { id: 4, messageId: "other-1", role: "user", source: "withdrawn", parts: [] },
    ]);
    expect(replies.phase).toBe("active");

    replies.read([{ id: 5, role: "assistant", parts: [{ type: "text", text: "Done!" }] }]);
    expect(activeReply).toHaveBeenCalledExactlyOnceWith("Done!", "answer");
    expect(replies.phase).toBe("idle");

    const secondReply = vi.fn();
    replies.watch("voice-2", secondReply, call.signal);
    replies.read([
      { id: 6, messageId: "voice-2", role: "user", parts: [{ type: "text", text: "Check" }] },
      { id: 7, messageId: "voice-2", role: "user", source: "withdrawn", parts: [] },
      { id: 8, role: "assistant", parts: [{ type: "text", text: "Ignored" }] },
    ]);
    expect(secondReply).not.toHaveBeenCalled();
    expect(replies.phase).toBe("idle");
  });

  it("spoken hear() does not hang if finish() is called before MediaRecorder onStart", async () => {
    vi.useFakeTimers();
    const micGate = Promise.withResolvers<object>();
    let recorderStopped = false;
    const track = {
      readyState: "live",
      stop: vi.fn(),
      addEventListener: vi.fn(),
    };
    const fakeStream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    };

    class FakeMediaRecorder {
      state: "inactive" | "recording" = "inactive";
      mimeType = "audio/webm";
      onstart: (() => void) | null = null;
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
        queueMicrotask(() => this.onstart?.());
      }
      stop() {
        if (this.state === "inactive") {
          return;
        }
        this.state = "inactive";
        recorderStopped = true;
        this.ondataavailable?.({
          data: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
        });
        this.onstop?.();
      }
    }

    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(() => micGate.promise) },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        async decodeAudioData() {
          return { numberOfChannels: 1, getChannelData: () => new Float32Array([0.1, 0.2]) };
        }
      },
    );

    const hearing = hear(new AbortController().signal, vi.fn(), vi.fn());
    const finished = hearing.finish();
    await vi.advanceTimersByTimeAsync(250);
    micGate.resolve(fakeStream);
    const samples = await finished;
    expect(recorderStopped).toBe(true);
    expect([...samples]).toEqual([0.10000000149011612, 0.20000000298023224]);
  });

  it("spoken hear() defers MediaRecorder.stop() until onstart and falls back if onstart never fires", async () => {
    vi.useFakeTimers();
    const recorders: Array<{
      state: "inactive" | "recording";
      stopped: boolean;
      onstart: (() => void) | null;
      onstop: (() => void) | null;
      ondataavailable: ((e: { data: Blob }) => void) | null;
      stop: () => void;
    }> = [];
    class ControlledMediaRecorder {
      state: "inactive" | "recording" = "inactive";
      stopped = false;
      mimeType = "audio/webm";
      onstart: (() => void) | null = null;
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      constructor() {
        recorders.push(this);
      }
      start() {
        this.state = "recording";
      }
      stop() {
        if (this.state === "inactive") {
          return;
        }
        this.state = "inactive";
        this.stopped = true;
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1])], { type: "audio/webm" }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          const track = { readyState: "live", stop: vi.fn(), addEventListener: vi.fn() };
          return { getTracks: () => [track], getAudioTracks: () => [track] };
        }),
      },
    });
    vi.stubGlobal("MediaRecorder", ControlledMediaRecorder);
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        async decodeAudioData() {
          return { numberOfChannels: 1, getChannelData: () => new Float32Array([0.5]) };
        }
      },
    );

    const first = hear(new AbortController().signal, vi.fn(), vi.fn());
    await first.ready;
    const doneFirst = first.finish();
    await vi.advanceTimersByTimeAsync(250);
    expect(recorders[0]?.stopped).toBe(false);
    recorders[0]?.onstart?.();
    expect(recorders[0]?.stopped).toBe(true);
    expect([...(await doneFirst)]).toEqual([0.5]);

    const controller = new AbortController();
    const second = hear(controller.signal, vi.fn(), vi.fn());
    await second.ready;
    controller.abort();
    expect(recorders[1]?.stopped).toBe(true);

    const third = hear(new AbortController().signal, vi.fn(), vi.fn());
    await third.ready;
    const doneThird = third.finish();
    await vi.advanceTimersByTimeAsync(250);
    expect(recorders[2]?.stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(recorders[2]?.stopped).toBe(true);
    expect([...(await doneThird)]).toEqual([0.5]);
  });

  it("liveDictation serializes finish() and ignores late samples arriving during finish", async () => {
    const firstUpload = Promise.withResolvers<string>();
    const calls: Array<number> = [];
    const live = liveDictation(
      new AbortController().signal,
      async (file) => {
        calls.push(file.size);
        if (calls.length === 1) {
          return firstUpload.promise;
        }
        return "second";
      },
      vi.fn(),
    );

    const chunk = new Float32Array(24_000 + 4 * 1200);
    chunk.fill(0.5, 0, 24_000);
    live.feed(chunk);
    expect(live.phase).toBe("uploading");

    const resultPromise = live.finish();
    expect(live.phase).toBe("finishing");
    expect(live.finish()).toBe(resultPromise);

    live.feed(new Float32Array(4 * 24_000).fill(0.8));

    firstUpload.resolve("first");
    expect(await resultPromise).toBe("first");
    expect(live.phase).toBe("done");
    expect(calls).toHaveLength(1);
  });

  it("ReadAloud recovers if SpeechSynthesisUtterance.onend never fires", () => {
    vi.useFakeTimers();
    const phases: Array<ReadAloudPhase> = [];
    const spoken: Array<string> = [];
    const synth = {
      speaking: true,
      pending: false,
      paused: false,
      cancel: vi.fn(() => {
        synth.speaking = false;
      }),
      speak: vi.fn((utterance: { text: string }) => {
        spoken.push(utterance.text);
        synth.speaking = true;
      }),
    };
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );

    startReadAloudSession("First sentence. Second sentence.", synth, (p) => phases.push(p));
    expect(phases).toEqual(["reading"]);
    expect(spoken).toEqual(["First sentence. "]);

    synth.speaking = false;
    vi.advanceTimersByTime(1000 + READ_ALOUD_POLL_MS);
    expect(spoken).toEqual(["First sentence. ", "Second sentence."]);

    synth.speaking = false;
    vi.advanceTimersByTime(1000 + READ_ALOUD_POLL_MS);
    expect(phases).toEqual(["reading", "idle"]);
  });
});
