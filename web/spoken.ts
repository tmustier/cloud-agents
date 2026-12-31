import { useSyncExternalStore } from "react";
import { api } from "./api.ts";
import { onForget } from "./kept.ts";
import { liveDictation } from "./dictation.ts";
import { microphone } from "./microphone.ts";
import { dictation, record, voiceSamples } from "./record.ts";

// agent-default (not a user rule): 2026-12-29 — people let go on their last syllable, so it records this much longer.
const TAIL_MS = 200;
// agent-default (not a user rule): 2026-12-29 — how loud speech is next to the loudest a microphone hears, and how much of a sound is left at the next piece of it.
const GAIN = 7;
const FADES = 0.97;

let left: File | undefined;
let source: string | undefined;
const recordings = new Set<() => void>();
function watchRecording(listener: () => void) {
  recordings.add(listener);
  return () => recordings.delete(listener);
}

/** Keeps a recording that could not be turned into words for the box of the next new agent, which offers to save it. */
export function leaveRecording(recording: File | undefined, from?: string): void {
  left = recording;
  source = from;
  for (const listener of recordings) {
    listener();
  }
}

export const useLeftRecording = (takesLeft: boolean, box: string): File | undefined =>
  useSyncExternalStore(watchRecording, () => (takesLeft || box === source ? left : undefined));

export function forgetRecording(): void {
  leaveRecording(undefined);
}

onForget(forgetRecording);

/** Keeps a recording cut short by losing its place, without starting another upload. */
export function keepInterrupted(
  person: AbortSignal,
  audio: Blob,
  report: (message: string) => void,
  box?: string,
) {
  if (!person.aborted && audio.size > 0) {
    const extension = audio.type.includes("mp4")
      ? "m4a"
      : audio.type.includes("ogg")
        ? "ogg"
        : "webm";
    leaveRecording(new File([audio], `voice.${extension}`, { type: audio.type }), box);
    report("Recording interrupted. You can save what you said in New agent.");
  }
}

/** What is said in `samples`; empty when nothing is. */
export async function wordsIn(samples: Float32Array, signal: AbortSignal): Promise<string> {
  const parts = [];
  for (const take of dictation(samples)) {
    parts.push(await api.transcribe(take, signal));
  }
  return parts.join(" ").trim();
}

export type HearingPhase = "starting" | "recording" | "finishing" | "finished";

export type Hearing = {
  /** Resolves once the microphone records. */
  readonly ready: Promise<void>;
  /** How loud it is now, from 0 to 1. */
  readonly level: () => number;
  /** Ends the recording and gives all of it. */
  readonly finish: () => Promise<Float32Array>;
};

/** Records from the microphone until `finish`, and has `preview` called with the words so far. */
export function hear(
  signal: AbortSignal,
  preview: (words: string) => void,
  stopped: (audio: Blob | undefined) => void,
): Hearing {
  const ready = Promise.withResolvers<void>();
  const previewing = new AbortController();
  const live = liveDictation(AbortSignal.any([signal, previewing.signal]), api.transcribe, preview);
  let level = 0;
  let phase: HearingPhase = "starting";
  let end: (() => void) | undefined;
  const feed = (samples: Float32Array) => {
    live.feed(samples);
    let power = 0;
    for (const value of samples) {
      power += value * value;
    }
    level = Math.max(level * FADES, Math.min(1, Math.sqrt(power / samples.length) * GAIN));
  };
  const tapInto = async (stream: MediaStream) => {
    // Safari lets a page without a press open its audio only while it records.
    const tap = await microphone(AbortSignal.any([signal, previewing.signal]), feed);
    if (previewing.signal.aborted || signal.aborted) {
      tap?.close();
      return;
    }
    tap?.connect(stream);
    previewing.signal.addEventListener("abort", () => tap?.close(), { once: true });
  };
  const recording = record(
    signal,
    (finish) => {
      end = finish;
      ready.resolve();
      if (phase === "finishing") {
        phase = "finished";
        finish();
      } else if (phase === "starting") {
        phase = "recording";
      }
    },
    (stream) => void tapInto(stream),
  ).finally(() => {
    phase = "finished";
    previewing.abort();
  });
  void recording.then(stopped, (error: unknown) => {
    stopped(undefined);
    ready.reject(error);
  });
  return {
    ready: ready.promise,
    level: () => level,
    finish: async () => {
      if (phase === "starting") {
        phase = "finishing";
      }
      await new Promise((resolve) => {
        setTimeout(resolve, TAIL_MS);
      });
      if (phase === "recording") {
        phase = "finished";
        end?.();
      } else if (phase === "finishing" && end !== undefined) {
        phase = "finished";
        end();
      }
      return voiceSamples(await recording);
    },
  };
}
