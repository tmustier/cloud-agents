import { ANTIGRAVITY } from "./antigravity/sign-in.ts";

/** How much of one tool answer reaches the model whole. */
export type AnswerRoom = { bytes: number; lines: number };

/**
 * The CLI of Antigravity keeps 10,240 bytes of any tool result, the first and last 4.95 KB of a longer one, and parks
 * the rest in a file the model seldom opens. Pi keeps the first 50 KB or 2,000 lines.
 */
// agent-default (not a user rule): 2027-01-02 — a little under each harness's limit, for the line the answer ends with.
const AGY_ROOM: AnswerRoom = { bytes: 9000, lines: 2000 };
const PI_ROOM: AnswerRoom = { bytes: 48_000, lines: 1900 };

export const answerRoom = (provider: string | undefined): AnswerRoom =>
  provider === ANTIGRAVITY ? AGY_ROOM : PI_ROOM;

const encoder = new TextEncoder();

export const bytesOf = (text: string): number => encoder.encode(text).length;

const linesOf = (text: string): number => text.split("\n").length;

/** Whether `text` reaches the model whole. */
export const fitsIn = (text: string, room: AnswerRoom): boolean =>
  bytesOf(text) <= room.bytes && linesOf(text) <= room.lines;

/** What is left of `room` once `text` is in it, with the line break after it. */
export function roomAfter(text: string, room: AnswerRoom): AnswerRoom {
  return { bytes: room.bytes - bytesOf(text) - 1, lines: room.lines - linesOf(text) };
}

/** The longest start of `text` within `bytes` in UTF-8 that doesn't split a character. */
export function headBytes(text: string, bytes: number): string {
  if (bytesOf(text) <= bytes) {
    return text;
  }
  let low = 0;
  let high = Math.min(text.length, Math.max(0, bytes));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytesOf(text.slice(0, mid)) <= bytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  const cut = text.slice(0, low);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * How many of `parts`, taken in order and joined by line breaks, fit in `room`. `reserve` is kept for what is said
 * after them when some are left out.
 */
export function partsThatFit(
  parts: ReadonlyArray<string>,
  room: AnswerRoom,
  reserve: AnswerRoom,
): number {
  let bytes = 0;
  let lines = 0;
  for (const [index, part] of parts.entries()) {
    bytes += bytesOf(part) + (index === 0 ? 0 : 1);
    lines += linesOf(part);
    const isLast = index === parts.length - 1;
    const limit = isLast
      ? room
      : { bytes: room.bytes - reserve.bytes, lines: room.lines - reserve.lines };
    if (bytes > limit.bytes || lines > limit.lines) {
      return index;
    }
  }
  return parts.length;
}

type ReadsAgent<C> = {
  agent(context: C): Promise<{ readonly model?: { readonly provider: string } }>;
};

/** The room for an answer of the model that the calling conversation has now. */
export async function roomFor<C>(api: ReadsAgent<C>, context: C): Promise<AnswerRoom> {
  return answerRoom((await api.agent(context)).model?.provider);
}
