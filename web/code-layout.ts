import type { TextPlace } from "./text-place.ts";

export const isSpace = (letter: string): boolean => /\s/.test(letter);

type Letter = { at: number; letter: string; spaces: string };

function lettersOf(text: string): Array<Letter> {
  const letters: Array<Letter> = [];
  let from = 0;
  for (let at = 0; at < text.length; at += 1) {
    const letter = text.charAt(at);
    if (!isSpace(letter)) {
      letters.push({ at, letter, spaces: text.slice(from, at) });
      from = at + 1;
    }
  }
  return letters;
}

const QUOTES = "'\"`";
const isAlike = (one: string, other: string): boolean =>
  one === other ||
  one.toLowerCase() === other.toLowerCase() ||
  (QUOTES.includes(one) && QUOTES.includes(other));

// agent-default (not a user rule): 2027-01-02 — how far ahead is looked to tell a letter that was added from one left out, and how many of those letters may differ.
const AHEAD = 48;
const MOST_APART = 36;

function isAdded(
  written: ReadonlyArray<Letter>,
  formatted: ReadonlyArray<Letter>,
  from: number,
  to: number,
): boolean | undefined {
  const ends = { from: written.length - from, to: formatted.length - to };
  let below: Array<number> = Array.from({ length: AHEAD + 1 }, (_, step) =>
    ends.from > AHEAD ? 0 : Math.max(ends.to - step, 0),
  );
  let first = 0;
  for (let left = Math.min(AHEAD, ends.from) - 1; left >= 0; left -= 1) {
    const width = Math.min(AHEAD, ends.to);
    const row: Array<number> = [];
    row[width] = ends.to > AHEAD ? 0 : ends.from - left;
    for (let added = width - 1; added >= 0; added -= 1) {
      const one = written[from + left];
      const other = formatted[to + added];
      row[added] =
        one !== undefined && other !== undefined && isAlike(one.letter, other.letter)
          ? (below[added + 1] ?? 0)
          : 1 + Math.min(below[added] ?? 0, row[added + 1] ?? 0);
    }
    if (left === 0) {
      first = below[0] ?? 0;
    }
    below = row;
  }
  return (below[0] ?? 0) > MOST_APART ? undefined : (below[1] ?? 0) < first;
}

const isOfWord = (letter: string): boolean => /[\p{L}\p{N}_$]/u.test(letter);

/**
 * The letters of `written` with the spaces and line breaks of `formatted`, so that what a formatter did to quotes, commas
 * and brackets isn't shown as if it were in the file.
 */
export function respaced(written: string, formatted: string): string | undefined {
  const own = lettersOf(written);
  const laid = lettersOf(formatted);
  const parts: Array<string> = [];
  let spaces = "";
  let isInAddedBracket = false;
  let before = "";
  let to = 0;
  let from = 0;
  const put = (letter: string) => {
    const isInWord = isOfWord(before) && isOfWord(letter);
    if (isInWord && own[from]?.spaces === "") {
      parts.push(letter);
    } else {
      parts.push(isInWord && spaces === "" ? " " : spaces, letter);
      spaces = "";
    }
    before = letter;
    from += 1;
  };
  while (from < own.length) {
    const letter = own[from]?.letter ?? "";
    const other = laid[to];
    if (other !== undefined && isAlike(letter, other.letter)) {
      spaces += isInAddedBracket ? "" : other.spaces;
      isInAddedBracket = false;
      to += 1;
      put(letter);
      continue;
    }
    const added = isAdded(own, laid, from, to);
    if (added === undefined) {
      return undefined;
    }
    if (added && other !== undefined) {
      spaces += isInAddedBracket || other.letter === ")" ? "" : other.spaces;
      isInAddedBracket = other.letter === "(";
      to += 1;
    } else if (";,)]}".includes(letter)) {
      parts.push(letter);
      before = letter;
      from += 1;
    } else {
      put(letter);
    }
  }
  return `${parts.join("")}\n`;
}

const placesIn = (text: string): Array<number> => lettersOf(text).map(({ at }) => at);

function firstFrom(places: ReadonlyArray<number>, at: number): number {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((places[middle] ?? 0) < at) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

const between =
  (from: ReadonlyArray<number>, to: ReadonlyArray<number>) =>
  ({ start, end }: TextPlace): TextPlace => {
    const first = to[firstFrom(from, start)] ?? (to.at(-1) ?? -1) + 1;
    const last = to[firstFrom(from, end) - 1];
    return { start: first, end: last === undefined ? first : Math.max(first, last + 1) };
  };

/** Where the same letters are in a text and in the same text with other spaces. */
export function samePlaces(one: string, other: string) {
  const ones = placesIn(one);
  const others = placesIn(other);
  return { toOther: between(ones, others), toOne: between(others, ones) };
}

/** For each line of `shown`, the number of the line of `written` that begins on it, if one does. */
export function numbersFor(
  written: string,
  shown: string,
  first: number,
): Array<number | undefined> {
  const places = placesIn(written);
  let letter = 0;
  let at = 0;
  let number = first;
  let given = first - 1;
  return shown.split("\n").map((line) => {
    const length = lettersOf(line).length;
    const to = places[letter];
    letter += length;
    if (length === 0 || to === undefined) {
      return undefined;
    }
    for (; at < to; at += 1) {
      number += written.charAt(at) === "\n" ? 1 : 0;
    }
    if (number === given) {
      return undefined;
    }
    given = number;
    return number;
  });
}
