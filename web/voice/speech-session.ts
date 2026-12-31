/*
 * Room queue adapted from badlogic/pi-roam-voice at 528bc0ed (MIT; see LICENSE).
 */
import { parseJsonObject } from "../../src/parse.ts";
import type { TimelineEntry, TimelineLive, TimelinePart } from "../../src/timeline.ts";
import { openMicrophone } from "../open-microphone.ts";
import { BargeInDetector, Pcm16kResampler } from "./barge-in.ts";
import { ECHO_TAIL_MS, Interruption } from "./interruption.ts";
import type { FinalResult } from "./interruption.ts";
import { SpeechPlayback } from "./playback.ts";
import { bargeInPhase, echoCancellationFor } from "./policy.ts";
import { AGENT_AUDIO, parseRoomFrame, sendMicrophone, speechParts } from "./protocol.ts";
import type { RoomCommand } from "./protocol.ts";
import { isStopCommand, SpeechChunker } from "./speech-text.ts";
import type { VoicePrefs } from "./prefs.ts";

export type SpeechLifecycle = "idle" | "starting" | "connected" | "stopped";

export type SpeechPhase =
  | "connecting"
  | "paused"
  | "listening"
  | "hearing"
  | "working"
  | "preparing"
  | "speaking"
  | "error";

export type SpeechState = {
  phase: SpeechPhase;
  muted: boolean;
  audioBlocked: boolean;
  captions: { user: string; assistant: string };
  error?: string;
};

export type SpeechSessionCallbacks = {
  roomUrl: (silence: number) => string;
  setVoiceMode: (active: boolean, language?: string) => Promise<void>;
  send: (text: string, key: string, signal?: AbortSignal) => Promise<void>;
  stopAgent: () => Promise<void>;
  onState: (state: SpeechState) => void;
  onLevel: (level: number) => void;
};

// pi-roam-voice's window stays inside pi-speech's 32 pending utterances per room.
const MAX_IN_ROOM = 8;
// pi-roam-voice's deadline for a missing end event.
const SPEAK_TIMEOUT_MS = 120_000;

const MIC_CONSTRAINTS_BASE: MediaTrackConstraints = {
  noiseSuppression: true,
  autoGainControl: false,
  channelCount: 1,
};

function letGo(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

function textOfParts(parts: ReadonlyArray<TimelinePart>): string {
  return parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

/**
 * Live speech-to-speech session against the Worker's pi-speech room: streams mic audio with barge-in,
 * sends transcribed turns to the agent, and reads streaming/committed agent replies aloud sentence by sentence.
 */
export class SpeechSession {
  readonly #cb: SpeechSessionCallbacks;
  readonly #playback: SpeechPlayback;
  readonly #bargeIn = new BargeInDetector(16_000);
  readonly #resampler = new Pcm16kResampler();
  readonly #interruption: Interruption;
  #prefs: VoicePrefs;
  #lifecycle: SpeechLifecycle = "idle";
  #socket: WebSocket | undefined;
  #micStream: MediaStream | undefined;
  #micContext: AudioContext | undefined;
  #micNode: AudioNode | undefined;
  #wakeLock: WakeLockSentinel | undefined;
  #requestingLock = false;
  #voiceKeepAlive: ReturnType<typeof setInterval> | undefined;
  #muted = false;
  #hearing = false;
  #busy = false;
  #audioBlocked = false;
  #micBlockedUntil = 0;
  #lastSpokeAt = 0;
  #micLevel = 0;
  #captions = { user: "", assistant: "" };
  #error: string | undefined;
  #throughEntryId = 0;
  #partialChunker = new SpeechChunker();
  readonly #callId = crypto.randomUUID();
  #speakIndex = 0;
  readonly #unsent: Array<string> = [];
  readonly #outstanding = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; rate?: number }
  >();
  readonly #recentSaid: Array<string> = [];
  #sending = Promise.resolve();
  #sendAbort = new AbortController();
  readonly #lifetime = new AbortController();

  constructor(prefs: VoicePrefs, callbacks: SpeechSessionCallbacks, lastEntryId: number) {
    this.#prefs = prefs;
    this.#cb = callbacks;
    this.#throughEntryId = lastEntryId;
    this.#playback = new SpeechPlayback({
      setMicInputBlockedUntil: (time) => {
        this.#micBlockedUntil = time;
      },
      onSpeakingChange: (speaking) => {
        this.#micLevel = 0;
        if (!speaking) {
          this.#lastSpokeAt = Date.now();
        }
        this.#emit();
      },
      onPlaybackAudio: (samples, sampleRate) => {
        this.#bargeIn.handlePlaybackAudio(samples, sampleRate);
      },
      onLevel: callbacks.onLevel,
      onStalled: () => {
        this.#audioBlocked = true;
        this.#emit();
      },
      onContextState: (context) => {
        this.#audioBlocked = context.state === "suspended";
        this.#checkAudio();
      },
    });
    this.#interruption = new Interruption({
      state: () => ({
        busy: this.#busy,
        speaking: this.#playback.speaking || this.#waiting,
        echoing: Date.now() - this.#lastSpokeAt < ECHO_TAIL_MS,
        said: () => this.#recentSaid,
      }),
      cutSpeech: () => this.interruptSpeech(true),
      stopRun: () => {
        void this.#cb.stopAgent().catch(() => {});
      },
      dropStream: () => {
        this.#bargeIn.resetStreaming();
        this.#sendCommand({ type: "reset" });
      },
    });
  }

  get lifecycle(): SpeechLifecycle {
    return this.#lifecycle;
  }

  get #stopped(): boolean {
    return this.#lifecycle === "stopped";
  }

  get #connected(): boolean {
    return this.#lifecycle === "connected";
  }

  /** The microphone, unless the session has stopped by then. */
  async #openMicrophone(): Promise<MediaStream | undefined> {
    const open = async (echoCancellation: boolean) => {
      const stream = await openMicrophone({ ...MIC_CONSTRAINTS_BASE, echoCancellation });
      if (!this.#stopped) {
        return stream;
      }
      letGo(stream);
      return undefined;
    };
    // Asked for first: what comes after an `await` is no longer part of the press.
    const stream = await open(true);
    if (stream === undefined) {
      return undefined;
    }
    const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []);
    const cancelsEcho = echoCancellationFor(devices ?? []);
    if (cancelsEcho && !this.#stopped) {
      return stream;
    }
    letGo(stream);
    return this.#stopped ? undefined : open(false);
  }

  /** Must be called synchronously inside the user's tap gesture so iOS Safari unlocks playback. */
  async start(): Promise<void> {
    if (this.#lifecycle !== "idle") {
      return;
    }
    this.#lifecycle = "starting";
    try {
      this.#playback.unlock();
      this.#emit();
      if (!navigator.mediaDevices?.getUserMedia) {
        this.#fail("Live voice needs a browser with microphone support.");
        return;
      }
      const stream = await this.#openMicrophone();
      if (stream === undefined) {
        return;
      }
      this.#micStream = stream;
      const [track] = stream.getAudioTracks();
      if (!track || track.readyState === "ended") {
        this.#fail("Microphone disconnected. Start a new call.");
        return;
      }
      this.#setupMicCapture(stream);
      const { signal } = this.#lifetime;
      for (const event of ["mute", "unmute", "ended"]) {
        track.addEventListener(event, () => this.#checkAudio(), { signal });
      }
      const resume = () => {
        if (!document.hidden) {
          this.#checkAudio();
          if (!this.#stopped) {
            void this.#requestWakeLock();
            void this.#micContext?.resume().catch(() => {});
            void this.#playback.existingContext?.resume().catch(() => {});
          }
        }
      };
      void this.#requestWakeLock();
      document.addEventListener("visibilitychange", resume, { signal });
      window.addEventListener("pageshow", resume, { signal });
      void this.#cb.setVoiceMode(true, this.#prefs.language).catch(() => {});
      // agent-default (not a user rule): 2026-12-28 — refresh voice-mode TTL every 5 minutes while connected.
      this.#voiceKeepAlive = setInterval(() => {
        if (!this.#stopped) {
          void this.#cb.setVoiceMode(true, this.#prefs.language).catch(() => {});
        }
      }, 5 * 60_000);
      this.#connectSocket();
    } catch (error) {
      this.#fail(error instanceof Error ? error.message : "Could not open the microphone.");
    }
  }

  updatePrefs(prefs: VoicePrefs): void {
    const pauseChanged = prefs.pause !== this.#prefs.pause;
    this.#prefs = prefs;
    if (this.#connected) {
      this.#sendCommand({
        type: "config",
        voice: prefs.voice,
        speed: prefs.speed,
        language: prefs.language,
      });
      if (pauseChanged) {
        this.#sendCommand({ type: "vad", silence: prefs.pause });
      }
    }
  }

  setMuted(muted: boolean): FinalResult | undefined {
    if (this.#stopped || this.#muted === muted) {
      return undefined;
    }
    this.#muted = muted;
    let flushed: FinalResult | undefined;
    if (muted) {
      this.#hearing = false;
      this.#bargeIn.resetStreaming();
      flushed = this.#interruption.reset();
      this.#sendCommand({ type: "reset" });
      if (flushed.text !== undefined) {
        this.#handleTranscript(flushed.text);
      }
    }
    this.#emit();
    return flushed;
  }

  unblock(): void {
    if (this.#stopped) {
      return;
    }
    void this.#micContext?.resume().catch(() => {});
    this.#playback.unlock();
    this.#audioBlocked = false;
    this.#emit();
  }

  interruptSpeech(forBargeIn = false): void {
    this.#clearSpeech();
    if (forBargeIn) {
      this.#playback.cancelSpeechForBargeIn();
    } else {
      this.#playback.cancelSpeech();
    }
  }

  /** Feeds timeline updates from the chat so new streaming and committed agent replies are spoken aloud. */
  updateTimeline(entries: ReadonlyArray<TimelineEntry>, live: TimelineLive | undefined): void {
    if (this.#stopped) {
      return;
    }
    const wasBusy = this.#busy;
    this.#busy = live?.busy === true;
    for (const entry of entries) {
      if (entry.id <= this.#throughEntryId) {
        continue;
      }
      this.#throughEntryId = entry.id;
      if (entry.role === "assistant") {
        const text = textOfParts(entry.parts);
        if (entry.error === undefined && text && text !== "NO_REPLY") {
          const rest = this.#partialChunker.push(text, true);
          for (const sentence of rest) {
            this.#queueSpeak(sentence);
          }
        }
        this.#partialChunker = new SpeechChunker();
      }
    }
    if (wasBusy && !this.#busy) {
      this.#partialChunker = new SpeechChunker();
    }
    const partialText = live ? textOfParts(live.partial) : "";
    if (partialText && partialText !== "NO_REPLY") {
      const sentences = this.#partialChunker.push(partialText, false);
      for (const sentence of sentences) {
        this.#queueSpeak(sentence);
      }
    }
    this.#sendSentences();
    this.#emit();
  }

  stop(): void {
    if (this.#stopped) {
      return;
    }
    this.#lifecycle = "stopped";
    this.#sendAbort.abort();
    this.#sendAbort = new AbortController();
    this.#sending = Promise.resolve();
    this.#interruption.reset();
    this.#bargeIn.resetStreaming();
    if (this.#voiceKeepAlive !== undefined) {
      clearInterval(this.#voiceKeepAlive);
      this.#voiceKeepAlive = undefined;
      void this.#cb.setVoiceMode(false).catch(() => {});
    }
    this.#lifetime.abort();
    void this.#wakeLock?.release().catch(() => {});
    this.#wakeLock = undefined;
    this.#clearSpeech();
    this.#socket?.close(1000, "ended");
    this.#socket = undefined;
    this.#micNode?.disconnect();
    this.#micNode = undefined;
    if (this.#micContext) {
      void this.#micContext.close().catch(() => {});
      this.#micContext = undefined;
    }
    if (this.#micStream) {
      for (const track of this.#micStream.getTracks()) {
        track.stop();
      }
      this.#micStream = undefined;
    }
    this.#playback.close();
  }

  #connectSocket(): void {
    const url = this.#cb.roomUrl(this.#prefs.pause);
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.#socket = ws;
    ws.addEventListener("open", () => {
      if (this.#stopped || this.#socket !== ws) {
        return;
      }
      this.#checkAudio();
      if (this.#stopped) {
        return;
      }
      this.#lifecycle = "connected";
      this.#sendCommand({
        type: "config",
        voice: this.#prefs.voice,
        speed: this.#prefs.speed,
        language: this.#prefs.language,
      });
      this.#sendCommand({ type: "vad", silence: this.#prefs.pause });
      this.#sendSentences();
      this.#emit();
    });
    ws.addEventListener("message", (event: MessageEvent<string | ArrayBuffer>) => {
      if (this.#stopped || this.#socket !== ws) {
        return;
      }
      if (typeof event.data === "string") {
        this.#handleEvent(event.data);
      } else {
        this.#handleBinary(new Uint8Array(event.data));
      }
    });
    ws.addEventListener("error", () => {
      if (!this.#stopped && this.#socket === ws) {
        this.#fail("Could not connect to the voice server.");
      }
    });
    ws.addEventListener("close", (event) => {
      if (this.#stopped || this.#socket !== ws) {
        return;
      }
      this.#fail(event.reason || "Voice connection closed.");
    });
  }

  #setupMicCapture(stream: MediaStream): void {
    const context = new AudioContext();
    this.#micContext = context;
    context.addEventListener("statechange", () => this.#checkAudio(), {
      signal: this.#lifetime.signal,
    });
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(1024, 1, 1);
    const silent = context.createGain();
    silent.gain.value = 0;
    processor.onaudioprocess = (event) => {
      if (this.#stopped || this.#muted || !this.#connected) {
        return;
      }
      const input = event.inputBuffer.getChannelData(0);
      const rate = event.inputBuffer.sampleRate;
      const pcm = this.#resampler.push(input, rate);
      if (pcm.length === 0) {
        return;
      }
      if (!this.#playback.speaking) {
        let energy = 0;
        for (const sample of input) {
          energy += sample * sample;
        }
        this.#micLevel = Math.min(1, Math.sqrt(energy / input.length) * 8);
      }
      const settled = this.#interruption.tick();
      if (settled.text !== undefined) {
        this.#handleTranscript(settled.text);
        this.#emit();
      }
      if (Date.now() < this.#micBlockedUntil) {
        return;
      }
      const phase = bargeInPhase({
        hearing: this.#hearing || this.#interruption.pending,
        playing: this.#playback.speaking || this.#waiting,
      });
      const result = this.#bargeIn.observeMic(input, rate, pcm, phase, this.#playback.speaking);
      if (result.triggered && result.preroll) {
        this.#interruption.trigger();
        this.#sendAudio(result.preroll);
        return;
      }
      if (this.#bargeIn.shouldStreamMicNormally(phase) || this.#bargeIn.isStreaming()) {
        this.#sendAudio(pcm);
      }
    };
    source.connect(processor);
    processor.connect(silent);
    silent.connect(context.destination);
    this.#micNode = processor;
  }

  #sendAudio(pcm: Int16Array): void {
    const ws = this.#socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    sendMicrophone(ws, pcm);
  }

  #sendCommand(command: RoomCommand): void {
    const ws = this.#socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    ws.send(JSON.stringify(command));
  }

  get #waiting(): boolean {
    return this.#outstanding.size > 0 || this.#unsent.length > 0;
  }

  #queueSpeak(sentence: string): void {
    const text = sentence.trim();
    if (!text) {
      return;
    }
    this.#captions = {
      ...this.#captions,
      assistant: this.#captions.assistant ? `${this.#captions.assistant} ${text}` : text,
    };
    for (const part of speechParts(text)) {
      this.#unsent.push(part);
    }
  }

  #sendSentences(): void {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      return;
    }
    while (this.#outstanding.size < MAX_IN_ROOM) {
      const text = this.#unsent.shift();
      if (!text) {
        return;
      }
      const id = `${this.#callId}-${++this.#speakIndex}`;
      const timer = setTimeout(() => {
        this.#sendCommand({ type: "cancel", id });
        this.#endSentence(id, true);
      }, SPEAK_TIMEOUT_MS);
      this.#outstanding.set(id, { timer });
      this.#sendCommand({ type: "speak", id, text });
      this.#recentSaid.push(text);
      if (this.#recentSaid.length > 20) {
        this.#recentSaid.shift();
      }
    }
  }

  #endSentence(id: string, failed: boolean): void {
    const sentence = this.#outstanding.get(id);
    if (!sentence) {
      return;
    }
    clearTimeout(sentence.timer);
    this.#outstanding.delete(id);
    if (failed && sentence.rate !== undefined) {
      this.#playback.dropSentence(id);
    }
    this.#sendSentences();
    if (!this.#waiting) {
      if (this.#playback.speaking) {
        this.#playback.finishPcmStream();
      } else {
        this.#emit();
      }
    }
  }

  #clearSpeech(): void {
    this.#unsent.length = 0;
    for (const [id, sentence] of this.#outstanding) {
      clearTimeout(sentence.timer);
      this.#sendCommand({ type: "cancel", id });
    }
    this.#outstanding.clear();
  }

  #handleTranscript(text: string): void {
    this.#captions = { user: text, assistant: "" };
    if (isStopCommand(text)) {
      this.interruptSpeech();
      void this.#cb.stopAgent().catch(() => {});
    } else {
      this.#deliverTranscript(text);
    }
  }

  #handleEvent(raw: string): void {
    let event: ReturnType<typeof parseJsonObject>;
    try {
      event = parseJsonObject(raw);
    } catch {
      return;
    }
    const id = event["id"];
    switch (event["type"]) {
      case "speech_start":
        this.#hearing = true;
        this.#interruption.speechStart();
        this.#emit();
        return;
      case "speech_end":
        this.#hearing = false;
        this.#interruption.speechEnd();
        this.#bargeIn.resetStreaming();
        this.#emit();
        return;
      case "interim":
        if (typeof event["text"] === "string") {
          this.#captions = { ...this.#captions, user: event["text"] };
          this.#interruption.interim(event["text"]);
          this.#emit();
        }
        return;
      case "final": {
        this.#hearing = false;
        this.#bargeIn.resetStreaming();
        const spoken = typeof event["text"] === "string" ? event["text"] : "";
        const { text } = this.#interruption.final(spoken);
        if (text !== undefined) {
          this.#handleTranscript(text);
        }
        this.#emit();
        return;
      }
      case "speak_ack":
        if (event["duplicate"] === true && typeof id === "string") {
          this.#endSentence(id, true);
        }
        return;
      case "tts_start": {
        const sentence = typeof id === "string" ? this.#outstanding.get(id) : undefined;
        if (!sentence) {
          return;
        }
        const rate = event["sampleRate"];
        // Web Audio guarantees AudioBuffer rates from 8 kHz through 96 kHz.
        sentence.rate = typeof rate === "number" && rate >= 8000 && rate <= 96_000 ? rate : 44_100;
        this.#playback.startPcmStream();
        return;
      }
      case "tts_error":
      case "tts_done":
        if (typeof id === "string") {
          this.#endSentence(id, event["type"] === "tts_error" || event["cancelled"] === true);
        }
        return;
      case "error":
        if (typeof id === "string") {
          this.#endSentence(id, true);
          return;
        }
        if (event["code"] === "mic_rate") {
          return;
        }
        this.#fail(
          typeof event["message"] === "string" && event["message"] !== ""
            ? event["message"]
            : "Voice server error.",
        );
        return;
      default:
        return;
    }
  }

  #handleBinary(bytes: Uint8Array): void {
    const frame = parseRoomFrame(bytes);
    if (!frame || frame.kind !== AGENT_AUDIO) {
      return;
    }
    const rate = this.#outstanding.get(frame.id)?.rate;
    if (rate !== undefined) {
      this.#playback.pushPcmAudio(frame.id, frame.pcm, rate);
    }
  }

  #deliverTranscript(text: string): void {
    const key = crypto.randomUUID();
    const { signal } = this.#sendAbort;
    this.#sending = this.#sending
      .then(async () => {
        if (signal.aborted || this.#stopped) {
          return;
        }
        if (this.#busy) {
          await this.#cb.stopAgent().catch(() => {});
        }
        if (!signal.aborted && !this.#stopped) {
          await this.#cb.send(text, key, signal);
        }
      })
      .catch((error: unknown) => {
        if (!signal.aborted && !this.#stopped) {
          this.#fail(error instanceof Error ? error.message : "Could not send message.");
        }
      });
  }

  #checkAudio() {
    if (this.#stopped) {
      return;
    }
    if (this.#micStream?.getAudioTracks()[0]?.readyState === "ended") {
      this.#fail("Microphone disconnected. Start a new call.");
    } else if (
      this.#micContext?.state === "closed" ||
      this.#playback.existingContext?.state === "closed"
    ) {
      this.#fail("Audio disconnected. Start a new call.");
    } else if (this.#socket && this.#socket.readyState > WebSocket.OPEN) {
      this.#fail("Voice connection closed.");
    } else {
      this.#emit();
    }
  }

  async #requestWakeLock(): Promise<void> {
    if (this.#requestingLock || this.#wakeLock?.released === false) {
      return;
    }
    this.#requestingLock = true;
    try {
      const lock = await navigator.wakeLock?.request("screen");
      if (this.#stopped) {
        await lock?.release();
      } else {
        this.#wakeLock = lock;
      }
    } catch {
      // Wake lock is optional and may be refused when battery saver is on.
    } finally {
      this.#requestingLock = false;
    }
  }

  #fail(message: string): void {
    this.#error = message;
    this.#audioBlocked = false;
    this.#emit();
    this.stop();
  }

  #phase(): SpeechPhase {
    if (this.#error !== undefined) {
      return "error";
    }
    if (!this.#connected) {
      return "connecting";
    }
    // WebKit can unmute the track after visibility returns and both audio contexts resume.
    if (
      this.#micStream?.getAudioTracks()[0]?.muted ||
      this.#micContext?.state !== "running" ||
      this.#playback.existingContext?.state !== "running"
    ) {
      return "paused";
    }
    if (this.#hearing) {
      return "hearing";
    }
    if (this.#playback.speaking) {
      return "speaking";
    }
    if (this.#waiting) {
      return "preparing";
    }
    if (this.#busy) {
      return "working";
    }
    return "listening";
  }

  #emit(): void {
    if (this.#stopped) {
      return;
    }
    if (!this.#playback.speaking || this.#error) {
      this.#cb.onLevel(this.#muted || this.#error ? 0 : this.#micLevel);
    }
    this.#cb.onState({
      phase: this.#phase(),
      muted: this.#muted,
      audioBlocked: !this.#error && (this.#audioBlocked || this.#micContext?.state === "suspended"),
      captions: this.#captions,
      ...(this.#error !== undefined && { error: this.#error }),
    });
  }
}
