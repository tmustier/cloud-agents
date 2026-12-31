import { RATE, wav } from "./record.ts";

// agent-default (not a user rule): 2026-12-26 — cut at a pause after one second, or the quietest recent gap in continuous speech.
const FRAME = RATE / 20;
const FIRST = RATE;
const MAX = 4 * RATE;
const QUIET_FRAMES = 4;
const QUIET_POWER = 0.01;

export type DictationPhase = "idle" | "uploading" | "finishing" | "done" | "failed";

export function liveDictation(
  signal: AbortSignal,
  recognize: (file: File, signal: AbortSignal) => Promise<string>,
  preview: (words: string) => void,
) {
  const samples = new Float32Array(MAX);
  let phase: DictationPhase = "idle";
  let length = 0;
  let peak = 0;
  let quiet = 0;
  let gap = 0;
  let lowest = Infinity;
  let words = "";
  let busy: Promise<void> | undefined;
  let uploadId = 0;
  let finishing: Promise<string | undefined> | undefined;

  const currentPhase = (): DictationPhase => phase;

  const waitBusy = async (): Promise<void> => {
    while (busy !== undefined) {
      await busy;
    }
  };

  function submit(end: number) {
    const file = wav(samples.subarray(0, end));
    samples.copyWithin(0, end, length);
    length -= end;
    peak = quiet = gap = 0;
    lowest = Infinity;
    if (phase === "idle") {
      phase = "uploading";
    }
    const id = ++uploadId;
    busy = (async () => {
      try {
        const part = (await recognize(file, signal)).trim();
        if (currentPhase() !== "failed" && !signal.aborted && part) {
          words = words ? `${words} ${part}` : part;
          preview(words);
        }
      } catch {
        phase = "failed";
      } finally {
        if (uploadId === id) {
          busy = undefined;
        }
        if (currentPhase() === "uploading") {
          phase = "idle";
        }
      }
    })();
  }

  function feed(input: Float32Array) {
    if (phase === "finishing" || phase === "done" || phase === "failed" || signal.aborted) {
      return;
    }
    let offset = 0;
    while (
      offset < input.length &&
      (phase === "idle" || phase === "uploading") &&
      !signal.aborted
    ) {
      const count = Math.min(input.length - offset, FRAME - (length % FRAME));
      samples.set(input.subarray(offset, offset + count), length);
      length += count;
      offset += count;
      if (length % FRAME !== 0) {
        continue;
      }
      let power = 0;
      for (const value of samples.subarray(length - FRAME, length)) {
        power += value * value;
      }
      peak = Math.max(peak, power);
      quiet = power <= peak * QUIET_POWER ? quiet + 1 : 0;
      if (length > MAX - RATE && power <= lowest) {
        gap = length - FRAME / 2;
        lowest = power;
      }
      if (!busy && length >= FIRST && quiet >= QUIET_FRAMES) {
        if (peak === 0) {
          length = 0;
        } else {
          submit(length);
        }
      } else if (length === MAX) {
        if (busy) {
          phase = "failed";
        } else {
          submit(gap);
        }
      }
    }
  }

  function finish(): Promise<string | undefined> {
    if (finishing) {
      return finishing;
    }
    if (phase === "failed") {
      return Promise.resolve(undefined);
    }
    phase = "finishing";
    finishing = (async () => {
      await waitBusy();
      if (
        currentPhase() === "finishing" &&
        !signal.aborted &&
        length &&
        samples.subarray(0, length).some(Boolean)
      ) {
        submit(length);
        await waitBusy();
      }
      if (currentPhase() === "failed") {
        return undefined;
      }
      phase = "done";
      return words.trim();
    })();
    return finishing;
  }

  return {
    get phase(): DictationPhase {
      return phase;
    },
    feed,
    finish,
  };
}
