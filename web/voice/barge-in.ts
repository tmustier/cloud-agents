/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

import { HUMAN_RATE } from "./protocol.ts";

export type BargeInPhase =
  | "inactive"
  | "listening"
  | "hearing"
  | "thinking"
  | "tool"
  | "speaking"
  | "error";

export type BargeInDetectorState =
  | { readonly mode: "idle"; readonly phase: BargeInPhase }
  | {
      readonly mode: "monitoring";
      readonly phase: BargeInPhase;
      readonly consecutiveFrames: number;
    }
  | { readonly mode: "streaming"; readonly phase: BargeInPhase };

export const MARGIN = 3.5;
export const MIN_LEVEL = 0.003;
export const MAX_LEVEL = 0.018;
const FLOOR_FALL_S = 0.3;
const FLOOR_RISE_S = 8;

export const speechLevel = (floor: number): number =>
  Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, floor * MARGIN));

export type BargeInResult = {
  triggered: boolean;
  preroll?: Int16Array;
  metrics?: {
    micRms: number;
    residualRatio: number;
  };
};

export class BargeInDetector {
  #state: BargeInDetectorState = { mode: "idle", phase: "inactive" };
  #playbackReferenceSampleRate = 0;
  #playbackReferenceWrite = 0;
  #playbackReferenceSamples = 0;
  #playbackReferenceRing = new Float32Array(48_000 * 8);
  #micBufferWrite = 0;
  #micBufferSamples = 0;
  readonly #micBufferRing: Int16Array;
  readonly #residualThreshold: number;
  readonly #triggerFrames: number;
  #floor: number | undefined;

  constructor(targetSampleRate: number, residualThreshold = 0.62, triggerFrames = 5) {
    this.#micBufferRing = new Int16Array(targetSampleRate);
    this.#residualThreshold = residualThreshold;
    this.#triggerFrames = triggerFrames;
  }

  get floor(): number {
    return this.#floor ?? 0;
  }

  get state(): BargeInDetectorState {
    return this.#state;
  }

  resetStreaming(): void {
    if (this.#state.mode === "streaming") {
      this.#micBufferSamples = 0;
    }
    this.#state = { mode: "idle", phase: "inactive" };
  }

  isStreaming(): boolean {
    return this.#state.mode === "streaming";
  }

  handlePlaybackAudio(samples: Float32Array, sampleRate: number): void {
    if (this.#playbackReferenceSampleRate !== sampleRate) {
      this.#playbackReferenceSampleRate = sampleRate;
      this.#playbackReferenceRing = new Float32Array(sampleRate * 8);
      this.#playbackReferenceWrite = 0;
      this.#playbackReferenceSamples = 0;
    }
    for (const sample of samples) {
      this.#playbackReferenceRing[this.#playbackReferenceWrite] = sample;
      this.#playbackReferenceWrite =
        (this.#playbackReferenceWrite + 1) % this.#playbackReferenceRing.length;
      this.#playbackReferenceSamples += 1;
    }
  }

  observeMic(
    input: Float32Array,
    sampleRate: number,
    pcm: Int16Array,
    phase: BargeInPhase,
    ttsSpeaking: boolean,
  ): BargeInResult {
    this.#appendMicBuffer(pcm);
    const rms = this.#micRms(input);
    const level = speechLevel(this.#floor ?? rms);
    this.#follow(rms, input.length / sampleRate);
    this.#transitionPhase(phase);
    if (this.#state.mode !== "monitoring") {
      return { triggered: false };
    }
    const ratio =
      phase === "tool" && !ttsSpeaking ? 1 : this.#bargeResidualRatio(input, sampleRate);
    const triggered = rms >= level && ratio >= this.#residualThreshold;
    const consecutiveFrames = triggered
      ? this.#state.consecutiveFrames + 1
      : Math.max(0, this.#state.consecutiveFrames - 1);
    if (consecutiveFrames < this.#triggerFrames) {
      this.#state = { mode: "monitoring", phase, consecutiveFrames };
      return { triggered: false };
    }
    this.#state = { mode: "streaming", phase };
    return {
      triggered: true,
      preroll: this.#bufferedMicPcm(),
      metrics: { micRms: rms, residualRatio: ratio },
    };
  }

  shouldStreamMicNormally(phase: BargeInPhase): boolean {
    return phase === "listening" || phase === "hearing";
  }

  #transitionPhase(phase: BargeInPhase): void {
    if (this.#state.mode === "streaming") {
      if (this.#state.phase !== phase) {
        this.#state = { mode: "streaming", phase };
      }
      return;
    }
    if (!this.#shouldBufferForBargeIn(phase)) {
      if (this.#state.mode !== "idle" || this.#state.phase !== phase) {
        this.#state = { mode: "idle", phase };
      }
      return;
    }
    if (this.#state.mode !== "monitoring" || this.#state.phase !== phase) {
      this.#state = { mode: "monitoring", phase, consecutiveFrames: 0 };
    }
  }

  #shouldBufferForBargeIn(phase: BargeInPhase): boolean {
    return phase === "thinking" || phase === "tool" || phase === "speaking";
  }

  #appendMicBuffer(pcm: Int16Array): void {
    for (const sample of pcm) {
      this.#micBufferRing[this.#micBufferWrite] = sample;
      this.#micBufferWrite = (this.#micBufferWrite + 1) % this.#micBufferRing.length;
      this.#micBufferSamples = Math.min(this.#micBufferSamples + 1, this.#micBufferRing.length);
    }
  }

  #bufferedMicPcm(): Int16Array {
    const output = new Int16Array(this.#micBufferSamples);
    const start =
      (this.#micBufferWrite - this.#micBufferSamples + this.#micBufferRing.length) %
      this.#micBufferRing.length;
    for (let index = 0; index < this.#micBufferSamples; index++) {
      output[index] = this.#micBufferRing[(start + index) % this.#micBufferRing.length] ?? 0;
    }
    return output;
  }

  #follow(rms: number, seconds: number): void {
    if (this.#floor === undefined) {
      this.#floor = rms;
      return;
    }
    const tau = rms < this.#floor ? FLOOR_FALL_S : FLOOR_RISE_S;
    this.#floor += (rms - this.#floor) * (1 - Math.exp(-seconds / tau));
  }

  #micRms(input: Float32Array): number {
    let energy = 0;
    for (const sample of input) {
      energy += sample * sample;
    }
    return Math.sqrt(energy / Math.max(1, input.length));
  }

  #bargeResidualRatio(input: Float32Array, sampleRate: number): number {
    if (
      this.#playbackReferenceSampleRate !== sampleRate ||
      this.#playbackReferenceSamples < input.length
    ) {
      return 1;
    }
    let micEnergy = 0;
    for (const sample of input) {
      micEnergy += sample * sample;
    }
    micEnergy /= Math.max(1, input.length);
    if (micEnergy < 1e-7) {
      return 0;
    }
    let bestCorrelation = 0;
    let bestRatio = 1;
    for (let delayMs = 20; delayMs <= 420; delayMs += 10) {
      const delaySamples = Math.round((delayMs / 1000) * sampleRate);
      const start = this.#playbackReferenceSamples - delaySamples - input.length;
      let referenceEnergy = 0;
      let dot = 0;
      for (let index = 0; index < input.length; index++) {
        const reference = this.#readPlaybackReference(start + index);
        referenceEnergy += reference * reference;
        dot += (input[index] ?? 0) * reference;
      }
      referenceEnergy /= Math.max(1, input.length);
      dot /= Math.max(1, input.length);
      if (referenceEnergy < 1e-7) {
        continue;
      }
      const correlation = Math.abs(dot) / Math.sqrt(referenceEnergy * micEnergy);
      const explained = (dot * dot) / referenceEnergy;
      const ratio = Math.max(0, micEnergy - explained) / micEnergy;
      if (correlation > bestCorrelation) {
        bestCorrelation = correlation;
        bestRatio = ratio;
      }
    }
    return bestRatio;
  }

  #readPlaybackReference(totalIndex: number): number {
    if (totalIndex < 0 || totalIndex >= this.#playbackReferenceSamples) {
      return 0;
    }
    return this.#playbackReferenceRing[totalIndex % this.#playbackReferenceRing.length] ?? 0;
  }
}

/** Stateful box-filter resampler from microphone sample rate to 16 kHz mono PCM16. */
export class Pcm16kResampler {
  #rest = new Float32Array(0);
  #phase = 0;
  #rate = 0;

  push(input: Float32Array, rate: number): Int16Array {
    if (rate !== this.#rate) {
      this.reset();
      this.#rate = rate;
    }
    const samples = new Float32Array(this.#rest.length + input.length);
    samples.set(this.#rest);
    samples.set(input, this.#rest.length);
    const length = Math.max(0, Math.floor((samples.length * HUMAN_RATE - this.#phase) / rate));
    const output = new Int16Array(length);
    for (let index = 0; index < length; index++) {
      const start = Math.floor((this.#phase + index * rate) / HUMAN_RATE);
      const end = Math.min(
        samples.length,
        Math.max(start + 1, Math.floor((this.#phase + (index + 1) * rate) / HUMAN_RATE)),
      );
      let sum = 0;
      for (let at = start; at < end; at++) {
        sum += samples[at] ?? 0;
      }
      const sample = Math.max(-1, Math.min(1, sum / (end - start)));
      output[index] = sample < 0 ? sample * 0x80_00 : sample * 0x7f_ff;
    }
    const consumed = this.#phase + length * rate;
    const whole = Math.floor(consumed / HUMAN_RATE);
    this.#phase = consumed % HUMAN_RATE;
    this.#rest = samples.slice(whole);
    return output;
  }

  reset(): void {
    this.#rest = new Float32Array(0);
    this.#phase = 0;
  }
}
