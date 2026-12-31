/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

import { isStopCommand } from "./speech-text.ts";

export type InterruptionState = "idle" | "listening" | "candidate" | "confirming" | "held";

export type InterruptionContext = {
  busy: boolean;
  speaking: boolean;
  echoing?: boolean;
  said: () => ReadonlyArray<string>;
};

export type InterruptionDeps = {
  state: () => InterruptionContext;
  cutSpeech: () => void;
  stopRun: () => void;
  dropStream: () => void;
  now?: () => number;
};

export const CANDIDATE_START_MS = 1500;
export const ECHO_TAIL_MS = 3000;
// agent-default (not a user rule): 2026-12-31 — settle pending utterances if the server never sends a final.
export const UTTERANCE_TIMEOUT_MS = 10_000;
// agent-default (not a user rule): 2026-12-31 — shorter settle deadline after speech_end when awaiting final.
export const FINAL_SETTLE_MS = 5000;
// agent-default (not a user rule): 2026-12-31 — cap concurrent unresolved utterances so a missing final cannot grow unboundedly.
export const MAX_PENDING_UTTERANCES = 2;
const ECHO_SHARE = 0.7;

const FILLERS = new Set([
  "uh",
  "uhm",
  "um",
  "umm",
  "hm",
  "hmm",
  "mm",
  "mmm",
  "mhm",
  "mm-hmm",
  "uh-huh",
  "ah",
  "oh",
  "eh",
  "er",
  "erm",
  "huh",
  "ha",
]);

const wordsOf = (text: string): Array<string> =>
  (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).filter(
    (word) => !FILLERS.has(word),
  );

export function meaningful(text: string): boolean {
  return wordsOf(text).some((word) => word.length > 1 || /\p{N}/u.test(word));
}

const stem = (word: string): string => word.replace(/['’]s$/, "").replace(/(?<=\p{L}{3})s$/u, "");

export function isEcho(text: string, said: ReadonlyArray<string>): boolean {
  const words = wordsOf(text).map(stem);
  if (words.length < 3) {
    return false;
  }
  const known = new Set(said.flatMap(wordsOf).map(stem));
  const matched = new Set<number>();
  for (const [index, word] of words.entries()) {
    if (known.has(word)) {
      matched.add(index);
    }
    const next = words[index + 1];
    if (next !== undefined && known.has(stem(`${word}${next}`))) {
      matched.add(index);
      matched.add(index + 1);
    }
  }
  return matched.size >= Math.ceil(words.length * ECHO_SHARE);
}

export type FinalResult = { text: string | undefined; stopped: boolean };

type Utterance = {
  candidate: boolean;
  cut: boolean;
  stopped: boolean;
  overlapped: boolean;
  lastActivityAt: number;
  endedAt: number | undefined;
};

const EMPTY_RESULT: FinalResult = { text: undefined, stopped: false };

export class Interruption {
  readonly #deps: InterruptionDeps;
  #candidate: { at: number } | undefined;
  readonly #utterances: Array<Utterance> = [];
  readonly #held: Array<string> = [];
  #heldStopped = false;

  constructor(deps: InterruptionDeps) {
    this.#deps = deps;
  }

  get state(): InterruptionState {
    if (this.#held.length > 0) {
      return "held";
    }
    const active = this.#utterances.at(-1);
    if (active !== undefined) {
      return (active.candidate || active.overlapped) && !active.cut && !active.stopped
        ? "confirming"
        : "listening";
    }
    if (this.#candidate !== undefined) {
      return "candidate";
    }
    return "idle";
  }

  get pending(): boolean {
    return this.#candidate !== undefined;
  }

  get pendingUtterances(): number {
    return this.#utterances.length;
  }

  trigger(): void {
    if (this.#candidate) {
      return;
    }
    this.#candidate = { at: this.#now() };
  }

  speechStart(): void {
    const now = this.#now();
    this.#pruneStale(now);
    const context = this.#deps.state();
    while (this.#utterances.length >= MAX_PENDING_UTTERANCES) {
      this.#utterances.shift();
    }
    this.#utterances.push({
      candidate: this.#candidate !== undefined,
      cut: false,
      stopped: false,
      overlapped: context.speaking || context.echoing === true,
      lastActivityAt: now,
      endedAt: undefined,
    });
    this.#candidate = undefined;
  }

  speechEnd(): void {
    const current = this.#utterances.at(-1);
    if (current !== undefined && current.endedAt === undefined) {
      const now = this.#now();
      current.endedAt = now;
      current.lastActivityAt = now;
    }
  }

  tick(): FinalResult {
    const now = this.#now();
    const candidate = this.#candidate;
    if (candidate && now - candidate.at >= CANDIDATE_START_MS) {
      this.#candidate = undefined;
      this.#drop();
    }
    const prunedCandidate = this.#pruneStale(now);
    if (this.#utterances.length === 0) {
      if (prunedCandidate) {
        this.#drop();
      }
      if (this.#held.length > 0) {
        return this.#release();
      }
    }
    return EMPTY_RESULT;
  }

  interim(text: string): void {
    const current = this.#utterances.at(-1);
    if (current === undefined) {
      return;
    }
    current.lastActivityAt = this.#now();
    const context = this.#deps.state();
    current.overlapped ||= context.speaking || context.echoing === true;
    this.#consider(text, current);
  }

  final(text: string): FinalResult {
    const now = this.#now();
    this.#pruneStale(now);
    const utterance = this.#utterances.shift() ?? {
      candidate: false,
      cut: false,
      stopped: false,
      overlapped: false,
      lastActivityAt: now,
      endedAt: undefined,
    };
    const words =
      meaningful(text) && (utterance.cut || utterance.stopped || !this.#echo(text, utterance));
    if (words) {
      this.#consider(text, utterance);
    } else if (utterance.candidate) {
      this.#drop();
    }
    if (words) {
      this.#held.push(text);
      this.#heldStopped ||= utterance.stopped;
    }
    if (this.#utterances.length > 0) {
      return EMPTY_RESULT;
    }
    return this.#release();
  }

  reset(): FinalResult {
    this.#candidate = undefined;
    this.#utterances.length = 0;
    return this.#release();
  }

  #pruneStale(now: number): boolean {
    let droppedCandidate = false;
    while (this.#utterances.length > 0) {
      const head = this.#utterances[0];
      if (!head) {
        break;
      }
      const expired =
        head.endedAt !== undefined
          ? now - head.endedAt >= FINAL_SETTLE_MS
          : now - head.lastActivityAt >= UTTERANCE_TIMEOUT_MS;
      if (!expired) {
        break;
      }
      this.#utterances.shift();
      droppedCandidate ||= head.candidate && !head.cut && !head.stopped;
    }
    return droppedCandidate;
  }

  #release(): FinalResult {
    const text = this.#held.length > 0 ? this.#held.splice(0).join(" ") : undefined;
    const stopped = this.#heldStopped;
    this.#heldStopped = false;
    return { text, stopped };
  }

  #consider(text: string, utterance: Utterance): void {
    if (
      !meaningful(text) ||
      (!utterance.cut && !utterance.stopped && this.#echo(text, utterance))
    ) {
      return;
    }
    const context = this.#deps.state();
    const cut = context.speaking && !utterance.cut;
    const stop = context.busy && !utterance.stopped && !this.#heldStopped;
    if (!cut && !stop && !isStopCommand(text)) {
      return;
    }
    utterance.cut ||= cut;
    utterance.stopped ||= stop;
    if (cut) {
      this.#deps.cutSpeech();
    }
    if (stop) {
      this.#deps.stopRun();
    }
  }

  #echo(text: string, utterance: Utterance): boolean {
    const context = this.#deps.state();
    const near =
      context.speaking || context.echoing === true || utterance.candidate || utterance.overlapped;
    return near && isEcho(text, context.said());
  }

  #drop(): void {
    if (this.#utterances.length === 0 && !this.#candidate) {
      this.#deps.dropStream();
    }
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now();
  }
}
