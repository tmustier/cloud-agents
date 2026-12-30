/*
 * Adapted from badlogic/pi-roam-voice (MIT License).
 */

const SENTENCE_END = /[.!?…]+["')\]]*(?=\s)/g;
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|approx|e\.g\.|i\.e\.|Mr|Mrs|Ms|Dr|No|cf)\.$/i;

/** Strips Markdown syntax into plain speakable text; returns empty string when nothing is worth saying. */
export function speakable(markdown: string): string {
  let text = markdown.trim();
  if (/^\|/.test(text) || /^[-*_=]{3,}$/.test(text)) {
    return "";
  }
  text = text
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replaceAll(/<https?:\/\/[^>]+>/g, "a link")
    .replaceAll(/https?:\/\/\S+/g, "a link")
    .replaceAll(/`([^`]*)`/g, "$1")
    .replaceAll(/(\*\*|__)(.+?)\1/g, "$2")
    .replaceAll(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, "$1$2")
    .replaceAll(/~~(.+?)~~/g, "$1")
    .replaceAll(/[*#`|]+/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
}

/** Splits growing Markdown text into completed speakable sentences, skipping fenced code blocks and tables. */
export class SpeechChunker {
  #position = 0;
  #fence: string | undefined;

  push(text: string, final = false): Array<string> {
    const out: Array<string> = [];
    const emit = (raw: string) => {
      const sentence = speakable(raw);
      if (sentence) {
        out.push(sentence);
      }
    };
    while (this.#position < text.length) {
      const position = this.#position;
      const newline = text.indexOf("\n", position);
      const complete = newline !== -1;
      const lineEnd = complete ? newline : text.length;
      if (position === 0 || text[position - 1] === "\n") {
        const line = text.slice(position, lineEnd).trim();
        const fence = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
        if (this.#fence || fence || line.startsWith("|")) {
          if (!complete && !final) {
            break;
          }
          if (!this.#fence) {
            this.#fence = fence;
          } else if (fence === line && line.startsWith(this.#fence)) {
            this.#fence = undefined;
          }
          this.#position = complete ? newline + 1 : text.length;
          continue;
        }
      }
      const end = this.#sentenceEnd(text, position, lineEnd);
      if (end !== undefined) {
        emit(text.slice(position, end));
        this.#position = end;
        while (this.#position < lineEnd) {
          const ch = text[this.#position];
          if (ch === undefined || !/\s/.test(ch)) {
            break;
          }
          this.#position++;
        }
        continue;
      }
      if (complete) {
        emit(text.slice(position, newline));
        this.#position = newline + 1;
        continue;
      }
      if (final) {
        emit(text.slice(position));
        this.#position = text.length;
      }
      break;
    }
    return out;
  }

  #sentenceEnd(text: string, start: number, lineEnd: number): number | undefined {
    const line = text.slice(start, lineEnd);
    SENTENCE_END.lastIndex = 0;
    for (let match = SENTENCE_END.exec(line); match; match = SENTENCE_END.exec(line)) {
      const end = match.index + match[0].length;
      const before = line.slice(0, end);
      if ((before.match(/`/g)?.length ?? 0) % 2 === 1 || ABBREVIATION.test(before)) {
        continue;
      }
      if (start === 0 || text[start - 1] === "\n") {
        if (/^\s*\d+[.)]$/.test(before)) {
          continue;
        }
      }
      return start + end;
    }
    return undefined;
  }
}

const STOP = new Set([
  "stop",
  "stop it",
  "stop stop",
  "be quiet",
  "quiet",
  "shut up",
  "cancel",
  "never mind",
  "nevermind",
]);

export function isStopCommand(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  return (
    STOP.has(normalized) ||
    /^(?:ok(?:ay)?|please|hey) stop$/.test(normalized) ||
    /^stop please$/.test(normalized)
  );
}
