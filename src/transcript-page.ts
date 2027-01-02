import { head } from "./clip.ts";
import { headBytes, partsThatFit, roomAfter } from "./answer-room.ts";
import type { AnswerRoom } from "./answer-room.ts";

export type TranscriptLine = { role: string; text: string; at?: number };

// agent-default (not a user rule): 2026-12-09 — page size and per-line cap for transcript reads; 2027-01-02 — a quarter of the answer at most, so that a page holds a few lines.
const PAGE_LINES = 200;
const LINE_CHARS = 4000;
const NOTE_ROOM: AnswerRoom = { bytes: 120, lines: 1 };

const timeOf = (at: number) => new Date(at).toISOString().slice(0, 19).replace("T", " ");

/**
 * `agent_transcript`'s answer: from line `from` (negative counts from the end), `limit` lines at most, and fewer when
 * they don't fit in `room`, with where the next page starts.
 */
export function transcriptPage(
  id: string,
  lines: ReadonlyArray<TranscriptLine>,
  from: number | undefined,
  limit: number | undefined,
  room: AnswerRoom,
): string {
  const most = Math.max(1, limit ?? PAGE_LINES);
  const start =
    from === undefined
      ? 0
      : from < 0
        ? Math.max(0, lines.length + from)
        : Math.min(from, lines.length);
  const chars = Math.min(LINE_CHARS, Math.floor(room.bytes / 4));
  const shown = lines.slice(start, start + most).map((line, i) => {
    const when = line.at === undefined ? "" : ` ${timeOf(line.at)}`;
    const text =
      line.text.length > chars
        ? `${head(line.text, chars)}… (${line.text.length} chars)`
        : line.text;
    return `[${start + i}]${when} ${line.role}: ${text}`;
  });
  const title = (end: number) => `Agent ${id}: ${lines.length} lines; showing ${start}–${end}.`;
  const left = roomAfter(title(lines.length), room);
  const fit = partsThatFit(shown, left, NOTE_ROOM);
  const page =
    fit > 0 || shown.length === 0
      ? shown.slice(0, fit)
      : [`${headBytes(shown[0] ?? "", left.bytes - NOTE_ROOM.bytes - 3)}…`];
  const next = start + page.length;
  const more =
    next < lines.length ? `\n(${lines.length - next} more lines; next from=${next})` : "";
  return `${title(next - 1)}\n${page.join("\n")}${more}`;
}
