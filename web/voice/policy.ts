/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

import type { BargeInPhase } from "./barge-in.ts";

export function bargeInPhase(state: { hearing: boolean; playing: boolean }): BargeInPhase {
  if (state.hearing) {
    return "hearing";
  }
  return state.playing ? "speaking" : "listening";
}

export type AudioOutput = {
  readonly kind: string;
  readonly deviceId: string;
  readonly label: string;
};

const WORN = /head ?phones?|ear ?phones?|headset|ear ?buds?|airpods|in-ear|kopfh[oö]rer/i;

/** Disables browser AEC on worn headphones/earphones where Chrome's canceller otherwise suppresses barge-in. */
export function echoCancellationFor(devices: ReadonlyArray<AudioOutput>): boolean {
  const outputs = devices.filter((device) => device.kind === "audiooutput");
  const used = outputs.find((device) => device.deviceId === "default") ?? outputs[0];
  return !(used && WORN.test(used.label));
}
