import { EXCERPT_WORDS } from "./search-rank.ts";
import { plain, startsOf } from "./search-words.ts";

export const SPACE = 32;

/** Maps ASCII 0..127 to lowercase alphanumeric byte or SPACE (32) for delimiters. */
export const ASCII_NORM = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  if ((c >= 48 && c <= 57) || (c >= 97 && c <= 122)) {
    ASCII_NORM[c] = c;
  } else if (c >= 65 && c <= 90) {
    ASCII_NORM[c] = c + 32;
  } else {
    ASCII_NORM[c] = SPACE;
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const unitsKnown = new Map<string, string>();

function unitOf(unit: string): string {
  let known = unitsKnown.get(unit);
  if (known === undefined) {
    const base = plain(unit);
    known = /[\p{L}\p{N}\p{M}]/u.test(unit) ? (base.length === 1 ? base : unit) : " ";
    unitsKnown.set(unit, known);
  }
  return known;
}

export function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 128) {
      return true;
    }
  }
  return false;
}

/** `text` in small letters without accents, and a space for all that is no letter or digit. Each letter stays where it was. */
export function lettersOf(text: string): string {
  const len = text.length;
  if (!hasNonAscii(text)) {
    let changed = false;
    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i);
      if (ASCII_NORM[c] !== c) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      return text;
    }
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = ASCII_NORM[text.charCodeAt(i)] ?? SPACE;
    }
    return textDecoder.decode(out);
  }
  const lower = text.toLowerCase();
  const same =
    lower.length === len
      ? lower
      : Array.from({ length: len }, (_, at) => (text[at] ?? "").toLowerCase()[0]).join("");
  return same.replaceAll(/[^a-z0-9 ]/g, unitOf);
}

/** The words that a message has in a row for one way to write a word of the query: "src/agent" is two. */
export type SearchForm = {
  first: string;
  firstBytes: Uint8Array;
  others: ReadonlyArray<string>;
  othersBytes: ReadonlyArray<Uint8Array>;
  isAscii: boolean;
};

function isBytesAscii(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if ((bytes[i] ?? 0) >= 128) {
      return false;
    }
  }
  return true;
}

export function formsOf(word: string): Array<SearchForm> {
  const normalized = hasNonAscii(word) ? word.normalize("NFC") : word;
  const raw = startsOf(normalized).flatMap((start) => {
    const parts = lettersOf(start).split(" ").filter(Boolean);
    const first = parts[0];
    if (first === undefined) {
      return [];
    }
    const others = parts.slice(1);
    const firstBytes = textEncoder.encode(first);
    const othersBytes = others.map((o) => textEncoder.encode(o));
    const isAscii = isBytesAscii(firstBytes) && othersBytes.every(isBytesAscii);
    return [{ first, firstBytes, others, othersBytes, isAscii }];
  });
  if (raw.length <= 1) {
    return raw;
  }
  return raw.filter((form, index) => {
    if (form.others.length > 0) {
      return true;
    }
    for (let j = 0; j < raw.length; j++) {
      if (j === index) {
        continue;
      }
      const other = raw[j];
      if (
        other !== undefined &&
        other.others.length === 0 &&
        form.first.startsWith(other.first) &&
        (other.first.length < form.first.length || j < index)
      ) {
        return false;
      }
    }
    return true;
  });
}

const endsWord = (text: string, at: number) => at >= text.length || text.charCodeAt(at) === SPACE;

function endOf(text: string, others: ReadonlyArray<string>, from: number): number {
  let end = from;
  for (const word of others) {
    if (!endsWord(text, end)) {
      return -1;
    }
    while (text.charCodeAt(end) === SPACE) {
      end += 1;
    }
    if (!text.startsWith(word, end)) {
      return -1;
    }
    end += word.length;
  }
  return end;
}

export function placeOf(
  text: string,
  { first, others }: SearchForm,
  from = 0,
): [number, number] | undefined {
  for (let at = text.indexOf(first, from); at !== -1; at = text.indexOf(first, at + 1)) {
    if (at === 0 || text.charCodeAt(at - 1) === SPACE) {
      const end = endOf(text, others, at + first.length);
      if (end !== -1) {
        return [at, end];
      }
    }
  }
  return undefined;
}

type Place = { from: number; to: number; word: number };

const wordEnd = (text: string, at: number): number => {
  const end = text.indexOf(" ", at);
  return end === -1 ? text.length : end;
};

// agent-default (not a user rule): 2027-01-02 — words before the first match in an excerpt, and letters in which its other matches may stand.
const WORDS_BEFORE = 4;
const WITHIN = 90;

/** The words around the matches, cut before and after each matching word. */
export function excerptOf(
  text: string,
  letters: string,
  words: ReadonlyArray<Array<SearchForm>>,
): Array<string> {
  const places: Array<Place> = [];
  for (let word = 0; word < words.length; word++) {
    const forms = words[word];
    if (forms === undefined) {
      continue;
    }
    for (const form of forms) {
      let found = placeOf(letters, form);
      while (found !== undefined) {
        const to = wordEnd(letters, found[1]);
        places.push({ from: found[0], to, word });
        if (words.length === 1) {
          const limit = found[0] + WITHIN * 4;
          found = placeOf(letters, form, to);
          while (found !== undefined && found[0] <= limit) {
            const end = wordEnd(letters, found[1]);
            places.push({ from: found[0], to: end, word });
            found = placeOf(letters, form, end);
          }
          break;
        }
        found = placeOf(letters, form, to);
      }
    }
  }
  if (places.length > 1) {
    places.sort((a, b) => a.from - b.from || b.to - a.to);
  }
  let best = 0;
  if (words.length > 1 && places.length > 1) {
    let most = 0;
    const want = words.length;
    for (let index = 0; index < places.length; index++) {
      const anchor = places[index];
      if (anchor === undefined) {
        continue;
      }
      const from = anchor.from;
      let mask = 0;
      let count = 0;
      for (let at = index; at < places.length; at++) {
        const place = places[at];
        if (place === undefined || place.from > from + WITHIN) {
          break;
        }
        const bit = 1 << (place.word & 31);
        if ((mask & bit) === 0) {
          mask |= bit;
          count += 1;
        }
      }
      if (count > most) {
        most = count;
        best = index;
        if (most === want) {
          break;
        }
      }
    }
  }
  let from = places[best]?.from ?? 0;
  let count = 0;
  for (let at = from - 1; at >= 0 && count < WORDS_BEFORE; at--) {
    if (letters.charCodeAt(at) !== SPACE && (at === 0 || letters.charCodeAt(at - 1) === SPACE)) {
      from = at;
      count += 1;
    }
  }
  let to = from;
  for (let left = EXCERPT_WORDS; left > 0 && to < letters.length; left--) {
    while (letters.charCodeAt(to) === SPACE) {
      to += 1;
    }
    to = wordEnd(letters, to);
  }
  const isWhole = letters.slice(0, from).trim() === "";
  const pieces: Array<string> = [];
  let at = isWhole ? 0 : from;
  let open = isWhole ? "" : "…";
  for (const place of places) {
    if (place.from >= at && place.to <= to) {
      pieces.push(open + text.slice(at, place.from), text.slice(place.from, place.to));
      open = "";
      at = place.to;
    }
  }
  const isEnd = letters.slice(to).trim() === "";
  pieces.push(open + text.slice(at, isEnd ? undefined : to) + (isEnd ? "" : "…"));
  return pieces;
}
