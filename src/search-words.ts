export const wordsOf = (query: string): Array<string> =>
  query.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));

const ENDING = /^([a-z]{4,}?)(?:ing|ed|es|s)$/i;

/** The starts of words that count as `word`: "swiping" and "swipes" are found by "swipe", and it by them. */
export function startsOf(word: string): Array<string> {
  const stem = ENDING.exec(word)?.[1];
  if (stem !== undefined) {
    return [word, stem];
  }
  return /^[a-z]{3,}e$/i.test(word) ? [word, `${word.slice(0, -1)}ing`] : [word];
}

/** `text` without capitals and accents. */
export const plain = (text: string): string =>
  text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

const INSIDE_WORD = /(?<=[\p{L}\p{N}])/uy;

function startsAWord(text: string, start: string): boolean {
  for (let at = text.indexOf(start); at !== -1; at = text.indexOf(start, at + 1)) {
    INSIDE_WORD.lastIndex = at;
    if (!INSIDE_WORD.test(text)) {
      return true;
    }
  }
  return false;
}

/** Whether every word of `query` starts one of `text`, which is `plain` already. */
export function hasWords(text: string, query: string): boolean {
  const words = wordsOf(plain(query));
  return (
    words.length > 0 &&
    words.every((word) => startsOf(word).some((start) => startsAWord(text, start)))
  );
}

/** How many letters to add, drop, change or swap with the next to make `first` of `second`; more than `most` counts as `most + 1`. */
export function lettersApart(first: string, second: string, most: number): number {
  const a = Array.from(first);
  const b = Array.from(second);
  if (Math.abs(a.length - b.length) > most) {
    return most + 1;
  }
  let before: Array<number> = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const isSame = a[i - 1] === b[j - 1];
      let least = Math.min(
        (last[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (last[j - 1] ?? 0) + (isSame ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        least = Math.min(least, (before[j - 2] ?? 0) + 1);
      }
      row.push(least);
    }
    if (Math.min(...row) > most) {
      return most + 1;
    }
    before = last;
    last = row;
  }
  return Math.min(last[b.length] ?? most + 1, most + 1);
}
