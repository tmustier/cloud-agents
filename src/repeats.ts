// agent-default (not a user rule): 2026-12-29 — in the 50,000 replies kept by then, only nine repeated a short piece for even 500 characters, and all nine were a model that no longer got out of it.
export const REPEATED_CHARS = 2000;
// agent-default (not a user rule): 2026-12-29 — the longest piece among those nine had 17 characters, and repeated lines of a log up to 200.
const LONGEST_PIECE = 200;

/** The length of the piece that `text` repeats from `at` on, if it is short. */
function pieceAt(text: string, at: number): number | undefined {
  const start = text.slice(at, at + LONGEST_PIECE);
  const piece = text.slice(at + 1, at + 2 * LONGEST_PIECE).indexOf(start) + 1;
  return start.length === LONGEST_PIECE && piece > 0 ? piece : undefined;
}

/** Whether `text` is one short piece over and over. */
export function isOnePiece(text: string): boolean {
  const piece = pieceAt(text, 0);
  return piece !== undefined && text.startsWith(text.slice(piece));
}

/**
 * `text`, with a long run of one short piece written as the piece and how often it comes. Such a run throws models off:
 * after a command that printed one word 9000 times, Claude Opus 5.6 gave no answer in 6 of 10 tries, and once it
 * wrote that word until its output limit.
 */
export function withoutLongRuns(text: string): string {
  let kept = "";
  let from = 0;
  for (let at = 0; at + REPEATED_CHARS / 2 <= text.length;) {
    const piece = pieceAt(text, at);
    if (piece === undefined) {
      at += LONGEST_PIECE;
      continue;
    }
    let start = at;
    while (start > from && text[start - 1] === text[start - 1 + piece]) {
      start--;
    }
    let end = at + piece;
    while (end < text.length && text[end] === text[end - piece]) {
      end++;
    }
    if (end - start >= REPEATED_CHARS) {
      const more = Math.floor((end - start) / piece) - 1;
      const shown = start + piece;
      const characters = piece === 1 ? "character" : `${piece} characters`;
      kept += `${text.slice(from, shown)}[… the last ${characters} ${more.toLocaleString("en")} more times …]`;
      from = shown + more * piece;
    }
    at = Math.max(end, at + LONGEST_PIECE);
  }
  return kept + text.slice(from);
}
