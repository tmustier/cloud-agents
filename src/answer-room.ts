import { ANTIGRAVITY } from "./antigravity/sign-in.ts";

export type AnswerRoom = { bytes: number; lines: number };

// The Antigravity CLI keeps 10,240 bytes of a tool result, the first and last 4.95 KB of a longer one, and puts the
// rest in a file the model seldom opens. Pi keeps the first 50 KB or 2,000 lines.
// agent-default (not a user rule): 2027-01-02 — a little under each harness's limit, for the line the answer ends with.
const AGY_ROOM: AnswerRoom = { bytes: 9000, lines: 2000 };
const PI_ROOM: AnswerRoom = { bytes: 48_000, lines: 1900 };

// agent-default (not a user rule): 2027-01-02 — what a script gets of an answer, as pi-durable gives it of a command's.
export const SCRIPT_ROOM: AnswerRoom = { bytes: 1024 * 1024, lines: Infinity };

export const answerRoom = (provider: string | undefined): AnswerRoom =>
  provider === ANTIGRAVITY ? AGY_ROOM : PI_ROOM;

const encoder = new TextEncoder();

export const bytesOf = (text: string): number => encoder.encode(text).length;

const linesOf = (text: string): number => text.split("\n").length;

export const fitsIn = (text: string, room: AnswerRoom): boolean =>
  bytesOf(text) <= room.bytes && linesOf(text) <= room.lines;

export function roomAfter(text: string, room: AnswerRoom): AnswerRoom {
  return { bytes: room.bytes - bytesOf(text) - 1, lines: room.lines - linesOf(text) };
}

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
  readonly caller: "model" | "tools";
  agent(context: C): Promise<{ readonly model?: { readonly provider: string } }>;
};

export async function roomFor<C>(api: ReadsAgent<C>, context: C): Promise<AnswerRoom> {
  if (api.caller === "tools") {
    return SCRIPT_ROOM;
  }
  return answerRoom((await api.agent(context)).model?.provider);
}
