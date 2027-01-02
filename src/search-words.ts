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
export const plain = (text: string): string => {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 128) {
      return text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();
    }
  }
  return text.toLowerCase();
};

const INSIDE_WORD = /(?<=[\p{L}\p{N}])/uy;

function isAsciiWordChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || (code >= 65 && code <= 90);
}

function startsAWord(text: string, start: string): boolean {
  for (let at = text.indexOf(start); at !== -1; at = text.indexOf(start, at + 1)) {
    if (at === 0) {
      return true;
    }
    const prev = text.charCodeAt(at - 1);
    if (prev < 128) {
      if (!isAsciiWordChar(prev)) {
        return true;
      }
      continue;
    }
    INSIDE_WORD.lastIndex = at;
    if (!INSIDE_WORD.test(text)) {
      return true;
    }
  }
  return false;
}

/** Precompiled query word starts, so filtering thousands of names parses `query` once instead of per item. */
export type CompiledWords = ReadonlyArray<ReadonlyArray<string>>;

export function compileWords(query: string): CompiledWords {
  const words = wordsOf(plain(query));
  return words.map((word) => {
    const starts = startsOf(word);
    const [first, second] = starts;
    if (
      starts.length === 2 &&
      first !== undefined &&
      second !== undefined &&
      first.startsWith(second)
    ) {
      return [second];
    }
    return starts;
  });
}

/** Whether every word of `compiled` starts one of `text`, which is `plain` already. */
export function hasCompiledWords(text: string, compiled: CompiledWords): boolean {
  if (compiled.length === 0) {
    return false;
  }
  for (const starts of compiled) {
    let matched = false;
    for (const start of starts) {
      if (startsAWord(text, start)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      return false;
    }
  }
  return true;
}

/** Whether every word of `query` starts one of `text`, which is `plain` already. */
export function hasWords(text: string, query: string): boolean {
  return hasCompiledWords(text, compileWords(query));
}

let dpBefore = new Int32Array(64);
let dpLast = new Int32Array(64);
let dpCurr = new Int32Array(64);
let codeBufA = new Uint32Array(64);
let codeBufB = new Uint32Array(64);

function toCodePoints(str: string, buf: Uint32Array<ArrayBuffer>) {
  const sLen = str.length;
  let out = buf;
  if (out.length < sLen) {
    out = new Uint32Array(sLen * 2);
  }
  let n = 0;
  for (let i = 0; i < sLen; i++) {
    const cp = str.codePointAt(i) ?? 0;
    out[n++] = cp;
    if (cp > 0xff_ff) {
      i += 1;
    }
  }
  return { buf: out, len: n };
}

/** How many letters to add, drop, change or swap with the next to make `first` of `second`; more than `most` counts as `most + 1`. */
export function lettersApart(first: string, second: string, most: number): number {
  const aRes = toCodePoints(first, codeBufA);
  codeBufA = aRes.buf;
  const aLen = aRes.len;
  const bRes = toCodePoints(second, codeBufB);
  codeBufB = bRes.buf;
  const bLen = bRes.len;
  if (Math.abs(aLen - bLen) > most) {
    return most + 1;
  }
  const cols = bLen + 1;
  if (dpCurr.length < cols) {
    const cap = cols * 2;
    dpBefore = new Int32Array(cap);
    dpLast = new Int32Array(cap);
    dpCurr = new Int32Array(cap);
  }
  const a = codeBufA;
  const b = codeBufB;
  let before = dpBefore;
  let last = dpLast;
  let curr = dpCurr;
  for (let j = 0; j <= bLen; j++) {
    last[j] = j;
  }
  for (let i = 1; i <= aLen; i++) {
    const ai = a[i - 1] ?? 0;
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= bLen; j++) {
      const bj = b[j - 1] ?? 0;
      const del = (last[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (last[j - 1] ?? 0) + (ai === bj ? 0 : 1);
      let least = del < ins ? del : ins;
      if (sub < least) {
        least = sub;
      }
      if (i > 1 && j > 1 && ai === b[j - 2] && a[i - 2] === bj) {
        const swap = (before[j - 2] ?? 0) + 1;
        if (swap < least) {
          least = swap;
        }
      }
      curr[j] = least;
      if (least < rowMin) {
        rowMin = least;
      }
    }
    if (rowMin > most) {
      return most + 1;
    }
    const tmp = before;
    before = last;
    last = curr;
    curr = tmp;
  }
  const result = last[bLen] ?? most + 1;
  return result <= most ? result : most + 1;
}
