export type ReadAloudPhase = "idle" | "reading" | "failed";

// agent-default (not a user rule): 2026-12-31 — recover when browsers drop SpeechSynthesisUtterance.onend.
export const READ_ALOUD_POLL_MS = 500;
const READ_ALOUD_GRACE_MS = 1000;
const READ_ALOUD_MIN_TIMEOUT_MS = 15_000;
const READ_ALOUD_MAX_TIMEOUT_MS = 90_000;
const READ_ALOUD_MS_PER_CHAR = 250;

export type SpeechSynthLike = {
  readonly speaking: boolean;
  readonly pending: boolean;
  readonly paused: boolean;
  speak: (utterance: SpeechSynthesisUtterance) => void;
  cancel: () => void;
};

let stopReading: (() => void) | undefined;

export function currentReadAloudStop(): (() => void) | undefined {
  return stopReading;
}

export function stopReadAloud(): void {
  stopReading?.();
}

export function startReadAloudSession(
  text: string,
  synth: SpeechSynthLike,
  onPhase: (phase: ReadAloudPhase) => void,
): () => void {
  stopReading?.();
  let phase: ReadAloudPhase = "reading";
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    if (hardTimer !== undefined) {
      clearTimeout(hardTimer);
      hardTimer = undefined;
    }
  };

  const finish = (nextPhase: "idle" | "failed") => {
    if (phase !== "reading") {
      return;
    }
    phase = nextPhase;
    clearTimers();
    if (stopReading === stop) {
      stopReading = undefined;
    }
    synth.cancel();
    onPhase(nextPhase);
  };

  const stop = () => finish("idle");
  stopReading = stop;
  onPhase("reading");

  const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
  const sentences = segmenter.segment(text)[Symbol.iterator]();

  function next() {
    clearTimers();
    if (phase !== "reading" || stopReading !== stop) {
      return;
    }
    const part = sentences.next();
    if (part.done) {
      finish("idle");
      return;
    }
    const segment = part.value.segment;
    const speech = new SpeechSynthesisUtterance(segment);
    let settled = false;
    const advance = () => {
      if (settled || phase !== "reading" || stopReading !== stop) {
        return;
      }
      settled = true;
      next();
    };
    const startedAt = Date.now();
    speech.onend = advance;
    speech.onerror = () => {
      if (!settled && phase === "reading" && stopReading === stop) {
        settled = true;
        finish("failed");
      }
    };
    pollTimer = setInterval(() => {
      if (settled || phase !== "reading" || stopReading !== stop) {
        clearTimers();
        return;
      }
      if (
        Date.now() - startedAt >= READ_ALOUD_GRACE_MS &&
        !synth.speaking &&
        !synth.pending &&
        !synth.paused
      ) {
        advance();
      }
    }, READ_ALOUD_POLL_MS);
    const maxMs = Math.min(
      READ_ALOUD_MAX_TIMEOUT_MS,
      Math.max(READ_ALOUD_MIN_TIMEOUT_MS, segment.length * READ_ALOUD_MS_PER_CHAR),
    );
    hardTimer = setTimeout(() => {
      if (!settled && phase === "reading" && stopReading === stop) {
        settled = true;
        finish("idle");
      }
    }, maxMs);
    synth.speak(speech);
  }

  next();
  return stop;
}
