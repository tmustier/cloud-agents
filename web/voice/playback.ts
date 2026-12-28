/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

const pcmInitialPrebufferSeconds = 0.35;
const pcmScheduleLeadSeconds = 0.02;
const pcmRebufferSeconds = 0.15;
const pcmRebufferStepSeconds = 0.1;
const pcmRebufferMaxSeconds = 0.5;
const WATCHDOG_SLACK_MS = 2000;

export type PlaybackDeps = {
  setMicInputBlockedUntil: (time: number) => void;
  onSpeakingChange: (speaking: boolean) => void;
  onPlaybackAudio: (samples: Float32Array, sampleRate: number) => void;
  onLevel: (level: number) => void;
  onStalled: (context: AudioContext) => void;
  onContextState: (context: AudioContext) => void;
};

type ActivePcmStream = {
  sampleRate: number;
  nextPlayTime: number | undefined;
  pendingSources: number;
  doneRequested: boolean;
  finishResolve: (() => void) | undefined;
  nodes: Array<AudioNode>;
  cleanup: () => void;
  underruns: number;
  watchdog: ReturnType<typeof setTimeout> | undefined;
};

export class SpeechPlayback {
  readonly #deps: PlaybackDeps;
  #audioContext: AudioContext | undefined;
  #activePcmStream: ActivePcmStream | undefined;
  #reference: AudioNode | undefined;

  constructor(deps: PlaybackDeps) {
    this.#deps = deps;
  }

  context(): AudioContext {
    if (this.#audioContext) {
      return this.#audioContext;
    }
    const context = new AudioContext();
    this.#audioContext = context;
    context.onstatechange = () => this.#deps.onContextState(context);
    const reference = context.createGain();
    const referenceTap = context.createScriptProcessor(1024, 1, 1);
    const silentReference = context.createGain();
    silentReference.gain.value = 0;
    referenceTap.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      this.#deps.onPlaybackAudio(input, event.inputBuffer.sampleRate);
    };
    reference.connect(referenceTap);
    referenceTap.connect(silentReference);
    silentReference.connect(context.destination);
    this.#reference = reference;
    this.#deps.onContextState(context);
    return context;
  }

  /** Creates and unlocks AudioContext inside a tap gesture so iOS Safari allows later playback. */
  unlock(): void {
    const context = this.context();
    void context.resume().catch(() => {});
    try {
      const silence = context.createBuffer(1, 1, context.sampleRate);
      const source = context.createBufferSource();
      source.buffer = silence;
      source.connect(context.destination);
      source.start();
    } catch {
      // Ignore unlock failures on restricted devices; state change surfaces blocked state.
    }
  }

  get existingContext(): AudioContext | undefined {
    return this.#audioContext;
  }

  get speaking(): boolean {
    return this.#activePcmStream !== undefined;
  }

  #startAmpLoop(analyser: AnalyserNode): () => void {
    const data = new Uint8Array(analyser.fftSize);
    let smoothed = 0;
    let frameHandle = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) {
        return;
      }
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) {
        const centered = (sample - 128) / 128;
        sum += centered * centered;
      }
      const rms = Math.sqrt(sum / data.length);
      const amp = Math.min(1, rms * 3.4);
      smoothed = smoothed * 0.55 + amp * 0.45;
      this.#deps.onLevel(smoothed);
      frameHandle = requestAnimationFrame(tick);
    };
    frameHandle = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(frameHandle);
      this.#deps.onLevel(0);
    };
  }

  #clearActivePcmStream(resolveFinished: boolean): void {
    const stream = this.#activePcmStream;
    this.#activePcmStream = undefined;
    if (!stream) {
      return;
    }
    clearTimeout(stream.watchdog);
    stream.cleanup();
    for (const node of stream.nodes) {
      node.disconnect();
    }
    if (resolveFinished) {
      stream.finishResolve?.();
    }
  }

  #maybeFinishPcmStream(stream: ActivePcmStream): void {
    if (this.#activePcmStream !== stream || !stream.doneRequested || stream.pendingSources > 0) {
      return;
    }
    this.#clearActivePcmStream(true);
    this.#deps.onSpeakingChange(false);
    this.#deps.setMicInputBlockedUntil(Date.now() + 500);
  }

  cancelSpeech(): void {
    this.#clearActivePcmStream(true);
    this.#deps.onSpeakingChange(false);
    this.#deps.setMicInputBlockedUntil(Date.now() + 500);
  }

  cancelSpeechForBargeIn(): void {
    this.#clearActivePcmStream(false);
    this.#deps.onSpeakingChange(false);
    this.#deps.setMicInputBlockedUntil(0);
  }

  startPcmStream(sampleRate: number): void {
    this.#clearActivePcmStream(true);
    const context = this.context();
    void context.resume();
    const highpass = context.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 150;
    const lowpass = context.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 7200;
    const presence = context.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 2600;
    presence.Q.value = 0.9;
    presence.gain.value = 3.5;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -24;
    compressor.knee.value = 18;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.12;
    const output = context.createGain();
    output.gain.value = 0.98;
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.55;
    highpass.connect(lowpass);
    lowpass.connect(presence);
    presence.connect(compressor);
    compressor.connect(output);
    output.connect(context.destination);
    if (this.#reference) {
      output.connect(this.#reference);
    }
    output.connect(analyser);
    this.#activePcmStream = {
      sampleRate,
      nextPlayTime: undefined,
      pendingSources: 0,
      doneRequested: false,
      finishResolve: undefined,
      nodes: [highpass, lowpass, presence, compressor, output, analyser],
      cleanup: this.#startAmpLoop(analyser),
      underruns: 0,
      watchdog: undefined,
    };
    this.#deps.onSpeakingChange(true);
    this.#deps.setMicInputBlockedUntil(0);
  }

  pushPcmAudio(pcm: Uint8Array, sampleRate?: number): void {
    const stream = this.#activePcmStream;
    const audioContext = this.#audioContext;
    if (!stream || !audioContext || pcm.byteLength < 2) {
      return;
    }
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    const sampleCount = Math.floor(pcm.byteLength / 2);
    const audioBuffer = audioContext.createBuffer(1, sampleCount, sampleRate ?? stream.sampleRate);
    const channel = audioBuffer.getChannelData(0);
    for (let index = 0; index < sampleCount; index++) {
      channel[index] = view.getInt16(index * 2, true) / 32_768;
    }
    this.#pushAudioBuffer(audioBuffer);
  }

  #pushAudioBuffer(audioBuffer: AudioBuffer): void {
    const stream = this.#activePcmStream;
    const audioContext = this.#audioContext;
    if (!stream || !audioContext) {
      return;
    }
    stream.doneRequested = false;
    if (stream.nextPlayTime === undefined) {
      stream.nextPlayTime = audioContext.currentTime + pcmInitialPrebufferSeconds;
    }
    const source = audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(stream.nodes[0] ?? audioContext.destination);
    stream.pendingSources++;
    source.onended = () => {
      source.disconnect();
      stream.pendingSources--;
      this.#maybeFinishPcmStream(stream);
    };
    const underrunMs =
      (audioContext.currentTime + pcmScheduleLeadSeconds - stream.nextPlayTime) * 1000;
    let startAt = stream.nextPlayTime;
    if (underrunMs > 0) {
      stream.underruns++;
      const rebuffer = Math.min(
        pcmRebufferMaxSeconds,
        pcmRebufferSeconds + (stream.underruns - 1) * pcmRebufferStepSeconds,
      );
      startAt = audioContext.currentTime + rebuffer;
    }
    source.start(startAt);
    stream.nextPlayTime = startAt + audioBuffer.duration;
    this.#armWatchdog(stream, audioContext);
  }

  #armWatchdog(stream: ActivePcmStream, context: AudioContext): void {
    clearTimeout(stream.watchdog);
    const remainingMs = Math.max(0, ((stream.nextPlayTime ?? 0) - context.currentTime) * 1000);
    stream.watchdog = setTimeout(() => {
      if (this.#activePcmStream !== stream) {
        return;
      }
      if (context.state !== "running") {
        this.#clearActivePcmStream(true);
        this.#deps.onSpeakingChange(false);
        this.#deps.onStalled(context);
      } else if (stream.doneRequested) {
        this.#clearActivePcmStream(true);
        this.#deps.onSpeakingChange(false);
        this.#deps.setMicInputBlockedUntil(Date.now() + 500);
      }
    }, remainingMs + WATCHDOG_SLACK_MS);
  }

  finishPcmStream(): void {
    const stream = this.#activePcmStream;
    if (!stream) {
      return;
    }
    stream.doneRequested = true;
    if (stream.pendingSources === 0) {
      this.#maybeFinishPcmStream(stream);
    }
  }

  close(): void {
    this.#clearActivePcmStream(true);
    const context = this.#audioContext;
    this.#audioContext = undefined;
    this.#reference = undefined;
    if (context) {
      void context.close().catch(() => {});
    }
  }
}
