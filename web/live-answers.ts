import { CHANNEL } from "../src/live-page.ts";
import type { Message } from "./draft.ts";

export type LiveAnswer = { text: string; state: unknown };

export type Told = { kind: "restore"; state: unknown } | { kind: "sent" };

// agent-default (not a user rule): 2026-12-27
const LABEL_LENGTH = 60;

const chipFor = (id: string, { text, state }: LiveAnswer) => ({
  kind: "answer" as const,
  id: `answer:${id}`,
  label: text.replaceAll(/\s+/g, " ").slice(0, LABEL_LENGTH),
  page: id,
  text,
  state,
});

export function withAnswer(message: Message, id: string, answer: LiveAnswer | undefined): Message {
  const isIts = (part: Message[number]) =>
    typeof part !== "string" && part.kind === "answer" && part.page === id;
  if (answer === undefined) {
    return message.filter((part) => !isIts(part));
  }
  const chip = chipFor(id, answer);
  return message.some(isIts)
    ? message.map((part) => (isIts(part) ? chip : part))
    : [...message, chip];
}

export function answerIn(message: Message, id: string): LiveAnswer | undefined {
  for (const part of message) {
    if (typeof part !== "string" && part.kind === "answer" && part.page === id) {
      return { text: part.text, state: part.state };
    }
  }
  return undefined;
}

type MessagePart = Exclude<Message[number], string>;

const NO_CHIPS: ReadonlyArray<MessagePart> = [];

function chipsOf(message: Message): Array<MessagePart> {
  const chips: Array<MessagePart> = [];
  for (const part of message) {
    if (typeof part !== "string") {
      chips.push(part);
    }
  }
  return chips;
}

function sameChips(before: ReadonlyArray<MessagePart>, after: ReadonlyArray<MessagePart>): boolean {
  if (before.length !== after.length) {
    return false;
  }
  for (let index = 0; index < before.length; index += 1) {
    if (before[index] !== after[index]) {
      return false;
    }
  }
  return true;
}

const sameAnswer = (one: LiveAnswer | undefined, other: LiveAnswer | undefined) =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    one.text === other.text &&
    (one.state === other.state || JSON.stringify(one.state) === JSON.stringify(other.state)));

export class LiveAnswers {
  #message: Message = [];
  #chips: ReadonlyArray<MessagePart> = NO_CHIPS;
  #change: ((change: (now: Message) => Message) => void) | undefined;
  #written: Message = [];
  readonly #watching = new Set<() => void>();
  readonly #reading = new Set<() => void>();
  readonly #hearing = new Map<string, (told: Told) => void>();
  readonly #shown = new Map<string, LiveAnswer | undefined>();

  attach(change: (change: (now: Message) => Message) => void): () => void {
    this.#change = change;
    return () => {
      this.#change = undefined;
    };
  }

  readonly message = (): Message => this.#message;

  readonly watch = (changed: () => void): (() => void) => {
    this.#watching.add(changed);
    return () => this.#watching.delete(changed);
  };

  /** All that is in the message box, while `message` only changes with its chips. */
  readonly written = (): Message => this.#written;

  readonly watchWritten = (changed: () => void): (() => void) => {
    this.#reading.add(changed);
    return () => this.#reading.delete(changed);
  };

  edit(change: (now: Message) => Message): void {
    this.#change?.(change);
  }

  replace(id: string, chip: Exclude<Message[number], string> | undefined): void {
    this.#change?.((now) =>
      now.flatMap((part) =>
        typeof part === "string" || part.id !== id ? [part] : chip === undefined ? [] : [chip],
      ),
    );
  }

  update(message: Message): void {
    if (message !== this.#written) {
      this.#written = message;
      for (const changed of this.#reading) {
        changed();
      }
    }
    let hasChip = false;
    for (const part of message) {
      if (typeof part !== "string") {
        hasChip = true;
        break;
      }
    }
    if (!hasChip && this.#chips.length === 0) {
      return;
    }
    const chips = hasChip ? chipsOf(message) : NO_CHIPS;
    if (sameChips(this.#chips, chips)) {
      return;
    }
    this.#chips = chips;
    this.#message = message;
    for (const changed of this.#watching) {
      changed();
    }
    for (const [id, tell] of this.#hearing) {
      const answer = answerIn(message, id);
      if (!sameAnswer(answer, this.#shown.get(id))) {
        this.#shown.set(id, answer);
        tell({ kind: "restore", state: answer?.state });
      }
    }
  }

  sent(message: Message): void {
    for (const [id, tell] of this.#hearing) {
      if (answerIn(message, id) !== undefined) {
        this.#shown.set(id, undefined);
        tell({ kind: "sent" });
      }
    }
  }

  begin(chip: Extract<Message[number], { kind: "reply" }>): void {
    this.#change?.((now) => [
      chip,
      ...now.filter((part) => typeof part === "string" || part.kind !== "reply"),
    ]);
  }

  offer(id: string, answer: LiveAnswer | undefined): void {
    this.#shown.set(id, answer);
    this.#change?.((now) => withAnswer(now, id, answer));
  }

  join(id: string, tell: (told: Told) => void): () => void {
    this.#hearing.set(id, tell);
    this.#shown.set(id, answerIn(this.#message, id));
    return () => {
      if (this.#hearing.get(id) === tell) {
        this.#hearing.delete(id);
      }
    };
  }

  loaded(id: string): void {
    const answer = answerIn(this.#message, id);
    this.#shown.set(id, answer);
    if (answer !== undefined) {
      this.#hearing.get(id)?.({ kind: "restore", state: answer.state });
    }
  }
}

// agent-default (not a user rule): 2026-12-27 — a page as tall as its own frame plus something would grow for ever.
const TALLEST = 8000;
// agent-default (not a user rule): 2026-12-27 — far above any answer; a draft of 200,000 characters is not kept.
const LONGEST = 20_000;

export function said(
  data: unknown,
):
  | { kind: "ready" }
  | { kind: "height"; height: number }
  | { kind: "written"; at: { top: number; bottom: number } | undefined }
  | { kind: "answer"; answer: LiveAnswer | undefined }
  | undefined {
  if (typeof data !== "object" || data === null || !("channel" in data) || !("kind" in data)) {
    return undefined;
  }
  if (data.channel !== CHANNEL) {
    return undefined;
  }
  if (data.kind === "ready") {
    return { kind: "ready" };
  }
  if (data.kind === "height" && "height" in data && typeof data.height === "number") {
    return Number.isFinite(data.height) && data.height >= 0
      ? { kind: "height", height: Math.min(data.height, TALLEST) }
      : undefined;
  }
  if (data.kind === "written") {
    const top = "top" in data ? Number(data.top) : Number.NaN;
    const bottom = "bottom" in data ? Number(data.bottom) : Number.NaN;
    return {
      kind: "written",
      at: top >= 0 && bottom >= top && bottom <= TALLEST ? { top, bottom } : undefined,
    };
  }
  if (data.kind === "answer" && "text" in data && typeof data.text === "string") {
    const text = data.text.trim();
    const state = "state" in data ? data.state : undefined;
    if (text === "") {
      return { kind: "answer", answer: undefined };
    }
    const length = text.length + (JSON.stringify(state) ?? "").length;
    return length <= LONGEST ? { kind: "answer", answer: { text, state } } : undefined;
  }
  return undefined;
}
