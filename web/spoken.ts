import { api } from "./api.ts";
import { liveDictation } from "./dictation.ts";
import { microphone } from "./microphone.ts";
import { dictation, record, voiceSamples } from "./record.ts";

// agent-default (not a user rule): 2026-12-29 — people let go on their last syllable, so it records this much longer.
const TAIL_MS = 200;
// agent-default (not a user rule): 2026-12-29 — how loud speech is next to the loudest a microphone hears, and how much of a sound is left at the next piece of it.
const GAIN = 7;
const FADES = 0.97;

let left: File | undefined;

/** Keeps a recording that could not be turned into words for the box of the next new agent, which offers to save it. */
export function leaveRecording(recording: File): void {
  left = recording;
}

export const leftRecording = (): File | undefined => left;

export function forgetRecording(): void {
  left = undefined;
}

/** What is said in `samples`; empty when nothing is. */
export async function wordsIn(samples: Float32Array, signal: AbortSignal): Promise<string> {
  const parts = [];
  for (const take of dictation(samples)) {
    parts.push(await api.transcribe(take, signal));
  }
  return parts.join(" ").trim();
}

export type Hearing = {
  /** Resolves once the microphone records. */
  readonly ready: Promise<void>;
  /** How loud it is now, from 0 to 1. */
  readonly level: () => number;
  /** Ends the recording and gives all of it. */
  readonly finish: () => Promise<Float32Array>;
};

/** Records from the microphone until `finish`, and has `preview` called with the words so far. */
export function hear(signal: AbortSignal, preview: (words: string) => void): Hearing {
  const ready = Promise.withResolvers<void>();
  const previewing = new AbortController();
  const live = liveDictation(AbortSignal.any([signal, previewing.signal]), api.transcribe, preview);
  let level = 0;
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
    },
    (stream) => void tapInto(stream),
  ).finally(() => previewing.abort());
  recording.catch(ready.reject);
  return {
    ready: ready.promise,
    level: () => level,
    finish: async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, TAIL_MS);
      });
      end?.();
      return voiceSamples(await recording);
    },
  };
}
