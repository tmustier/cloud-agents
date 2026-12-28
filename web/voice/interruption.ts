/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

import { isStopCommand } from "./speech-text.ts";

export type InterruptionState = {
  busy: boolean;
  speaking: boolean;
  echoing?: boolean;
  said: () => ReadonlyArray<string>;
};

export type InterruptionDeps = {
  state: () => InterruptionState;
  cutSpeech: () => void;
  stopRun: () => void;
  dropStream: () => void;
  now?: () => number;
};

export const CANDIDATE_START_MS = 1500;
export const ECHO_TAIL_MS = 3000;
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

type Utterance = { candidate: boolean; cut: boolean; stopped: boolean; overlapped: boolean };

export class Interruption {
  readonly #deps: InterruptionDeps;
  #candidate: { at: number } | undefined;
  readonly #utterances: Array<Utterance> = [];
  readonly #held: Array<string> = [];
  #heldStopped = false;

  constructor(deps: InterruptionDeps) {
    this.#deps = deps;
  }

  get pending(): boolean {
    return this.#candidate !== undefined;
  }

  trigger(): void {
    if (this.#candidate) {
      return;
    }
    this.#candidate = { at: this.#now() };
  }

  speechStart(): void {
    const state = this.#deps.state();
    this.#utterances.push({
      candidate: this.#candidate !== undefined,
      cut: false,
      stopped: false,
      overlapped: state.speaking || state.echoing === true,
    });
    this.#candidate = undefined;
  }

  tick(): void {
    const candidate = this.#candidate;
    if (!candidate || this.#now() - candidate.at < CANDIDATE_START_MS) {
      return;
    }
    this.#candidate = undefined;
    this.#drop();
  }

  interim(text: string): void {
    const current = this.#utterances.at(-1);
    if (current === undefined) {
      return;
    }
    const state = this.#deps.state();
    current.overlapped ||= state.speaking || state.echoing === true;
    this.#consider(text, current);
  }

  final(text: string): FinalResult {
    const utterance = this.#utterances.shift() ?? {
      candidate: false,
      cut: false,
      stopped: false,
      overlapped: false,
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
      return { text: undefined, stopped: false };
    }
    return this.#release();
  }

  reset(): FinalResult {
    this.#candidate = undefined;
    this.#utterances.length = 0;
    return this.#release();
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
    const state = this.#deps.state();
    const cut = state.speaking && !utterance.cut;
    const stop = state.busy && !utterance.stopped && !this.#heldStopped;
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
    const state = this.#deps.state();
    const near =
      state.speaking || state.echoing === true || utterance.candidate || utterance.overlapped;
    return near && isEcho(text, state.said());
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
