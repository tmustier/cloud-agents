import {
  ASKED_WEIGHT,
  HALF_AS_MUCH_MS,
  MOST_FOUND,
  rowKey,
  searchedWords,
} from "../src/search-rank.ts";
import type { SaidRow } from "../src/search-rank.ts";
import {
  ASCII_NORM,
  excerptOf,
  formsOf,
  hasNonAscii,
  lettersOf,
  placeOf,
  SPACE,
} from "../src/search-excerpt.ts";
import type { SearchForm as Form } from "../src/search-excerpt.ts";
import { wordsOf } from "../src/search-words.ts";
import type { Found } from "../src/said.ts";

export { lettersOf };

const PREFIX2_RADIX = 36;
const PREFIX2_SLOTS = PREFIX2_RADIX * PREFIX2_RADIX;

/** Maps normalized ASCII byte to 0..35 (`0-9` -> 0..9, `a-z` -> 10..35) or 255 otherwise. */
const CHAR36 = new Uint8Array(128).fill(255);
for (let c = 48; c <= 57; c++) {
  CHAR36[c] = c - 48;
}
for (let c = 97; c <= 122; c++) {
  CHAR36[c] = c - 97 + 10;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function popcount32(v: number): number {
  v -= (v >>> 1) & 0x55_55_55_55;
  v = (v & 0x33_33_33_33) + ((v >>> 2) & 0x33_33_33_33);
  return (((v + (v >>> 4)) & 0x0f_0f_0f_0f) * 0x01_01_01_01) >>> 24;
}

/** Zero-allocation UTF-8 byte scan for ASCII compound forms (e.g. `src/agent.ts`). Returns true if matched, false if not, undefined if non-ASCII byte found. */
function matchAsciiCompoundBytes(
  bytes: Uint8Array,
  start: number,
  end: number,
  form: Form,
): boolean | undefined {
  const first = form.firstBytes;
  const fLen = first.length;
  const f0 = first[0] ?? 0;
  const others = form.othersBytes;
  const limit = end - fLen;
  for (let i = start; i <= limit; i++) {
    const b = bytes[i] ?? 0;
    if (b >= 128) {
      return undefined;
    }
    if (ASCII_NORM[b] !== f0) {
      continue;
    }
    if (i > start) {
      const prev = bytes[i - 1] ?? 0;
      if (prev >= 128) {
        return undefined;
      }
      if (ASCII_NORM[prev] !== SPACE) {
        continue;
      }
    }
    let ok = true;
    for (let j = 1; j < fLen; j++) {
      const c = bytes[i + j] ?? 0;
      if (c >= 128) {
        return undefined;
      }
      if (ASCII_NORM[c] !== first[j]) {
        ok = false;
        break;
      }
    }
    if (!ok) {
      continue;
    }
    let pos = i + fLen;
    for (const next of others) {
      if (pos < end) {
        const sep = bytes[pos] ?? 0;
        if (sep >= 128) {
          return undefined;
        }
        if (ASCII_NORM[sep] !== SPACE) {
          ok = false;
          break;
        }
      }
      while (pos < end) {
        const s = bytes[pos] ?? 0;
        if (s >= 128) {
          return undefined;
        }
        if (ASCII_NORM[s] !== SPACE) {
          break;
        }
        pos++;
      }
      const nLen = next.length;
      if (pos + nLen > end) {
        ok = false;
        break;
      }
      for (let j = 0; j < nLen; j++) {
        const c = bytes[pos + j] ?? 0;
        if (c >= 128) {
          return undefined;
        }
        if (ASCII_NORM[c] !== next[j]) {
          ok = false;
          break;
        }
      }
      if (!ok) {
        break;
      }
      pos += nLen;
    }
    if (ok) {
      return true;
    }
  }
  for (let i = Math.max(start, limit + 1); i < end; i++) {
    if ((bytes[i] ?? 0) >= 128) {
      return undefined;
    }
  }
  return false;
}

/**
 * An immutable, flat typed-array inverted-index segment.
 * Docs are grouped by agent and sorted by ascending `entry` within each agent, so `#together`
 * reduces to sequential L1-cache bitset popcount + `clz32` over `[agentDocStart[a], agentDocStart[a+1])`.
 */
export type SaidSegment = {
  readonly docCount: number;
  readonly chars: number;
  readonly firstId: number;
  readonly lastId: number;
  readonly agentIds: ReadonlyArray<string>;
  /** Start doc index of each agent (`length === agentIds.length + 1`). */
  readonly agentDocStart: Uint32Array<ArrayBuffer>;
  readonly docId: Uint32Array<ArrayBuffer>;
  readonly docAgent: Uint32Array<ArrayBuffer>;
  readonly docEntry: Uint32Array<ArrayBuffer>;
  readonly docPart: Int32Array<ArrayBuffer>;
  readonly docAt: Float64Array<ArrayBuffer>;
  readonly textBytes: Uint8Array<ArrayBuffer>;
  readonly textOff: Uint32Array<ArrayBuffer>;
  readonly termCount: number;
  readonly vocabBytes: Uint8Array<ArrayBuffer>;
  readonly vocabOff: Uint32Array<ArrayBuffer>;
  /** For each 2-char ASCII prefix slot (0..1295), `[startTerm, endTerm)` in `vocabOff`. */
  readonly prefix2: Uint32Array<ArrayBuffer>;
  readonly postBytes: Uint8Array<ArrayBuffer>;
  readonly postOff: Uint32Array<ArrayBuffer>;
  /** For dense terms whose varint posting list would be larger than a bitset: slot index in `denseBits`, else -1. */
  readonly denseSlot: Int32Array<ArrayBuffer>;
  /** Concatenated raw doc bitsets for dense terms (each `bitWords` Uint32s). */
  readonly denseBits: Uint32Array<ArrayBuffer>;
};

export function segmentBuffers(seg: SaidSegment): Array<ArrayBuffer> {
  return [
    seg.agentDocStart.buffer,
    seg.docId.buffer,
    seg.docAgent.buffer,
    seg.docEntry.buffer,
    seg.docPart.buffer,
    seg.docAt.buffer,
    seg.textBytes.buffer,
    seg.textOff.buffer,
    seg.vocabBytes.buffer,
    seg.vocabOff.buffer,
    seg.prefix2.buffer,
    seg.postBytes.buffer,
    seg.postOff.buffer,
    seg.denseSlot.buffer,
    seg.denseBits.buffer,
  ];
}

function compareUtf8(
  a: Uint8Array,
  aStart: number,
  aEnd: number,
  b: Uint8Array,
  bStart: number,
  bEnd: number,
): number {
  const aLen = aEnd - aStart;
  const bLen = bEnd - bStart;
  const min = aLen < bLen ? aLen : bLen;
  for (let i = 0; i < min; i++) {
    const diff = (a[aStart + i] ?? 0) - (b[bStart + i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return aLen - bLen;
}

function compareTermPrefix(
  vocab: Uint8Array,
  tStart: number,
  tEnd: number,
  prefix: Uint8Array,
): number {
  const tLen = tEnd - tStart;
  const pLen = prefix.length;
  const min = tLen < pLen ? tLen : pLen;
  for (let i = 0; i < min; i++) {
    const diff = (vocab[tStart + i] ?? 0) - (prefix[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return tLen < pLen ? -1 : 0;
}

function findPrefixRange(seg: SaidSegment, prefix: Uint8Array): [number, number] {
  const pLen = prefix.length;
  if (pLen === 0 || seg.termCount === 0) {
    return [0, 0];
  }
  let rangeLo = 0;
  let rangeHi = seg.termCount;
  if (pLen >= 2) {
    const c0 = prefix[0] ?? 255;
    const c1 = prefix[1] ?? 255;
    if (c0 < 128 && c1 < 128) {
      const i0 = CHAR36[c0] ?? 255;
      const i1 = CHAR36[c1] ?? 255;
      if (i0 < PREFIX2_RADIX && i1 < PREFIX2_RADIX) {
        const slot = (i0 * PREFIX2_RADIX + i1) * 2;
        rangeLo = seg.prefix2[slot] ?? 0;
        rangeHi = seg.prefix2[slot + 1] ?? 0;
        if (pLen === 2 || rangeLo === rangeHi) {
          return [rangeLo, rangeHi];
        }
      }
    }
  }
  const { vocabBytes: vocab, vocabOff: vOff } = seg;
  let lo = rangeLo;
  let hi = rangeHi;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = compareTermPrefix(vocab, vOff[mid] ?? 0, vOff[mid + 1] ?? 0, prefix);
    if (cmp < 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const start = lo;
  hi = rangeHi;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = compareTermPrefix(vocab, vOff[mid] ?? 0, vOff[mid + 1] ?? 0, prefix);
    if (cmp <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return [start, lo];
}

function findExactTerm(seg: SaidSegment, word: Uint8Array): number {
  const [lo, hi] = findPrefixRange(seg, word);
  if (lo >= hi) {
    return -1;
  }
  return (seg.vocabOff[lo + 1] ?? 0) - (seg.vocabOff[lo] ?? 0) === word.length ? lo : -1;
}

class PostingBuilder {
  termIds: Uint32Array;
  docIds: Uint32Array;
  length = 0;

  constructor(initialCapacity: number) {
    const cap = Math.max(256, initialCapacity);
    this.termIds = new Uint32Array(cap);
    this.docIds = new Uint32Array(cap);
  }

  push(termId: number, docId: number): void {
    const len = this.length;
    if (len === this.termIds.length) {
      const next = len * 2;
      const nextTerms = new Uint32Array(next);
      nextTerms.set(this.termIds);
      this.termIds = nextTerms;
      const nextDocs = new Uint32Array(next);
      nextDocs.set(this.docIds);
      this.docIds = nextDocs;
    }
    this.termIds[len] = termId;
    this.docIds[len] = docId;
    this.length = len + 1;
  }
}

/** Open-addressed UTF-8 byte-slice hash table for zero-allocation tokenization during segment building. */
class ByteTermTable {
  buf = new Uint8Array(4096);
  bufLen = 0;
  termStart = new Uint32Array(1024);
  termEnd = new Uint32Array(1024);
  termHash = new Uint32Array(1024);
  termLastDoc = new Int32Array(1024).fill(-1);
  termDf = new Uint32Array(1024);
  count = 0;
  slots = new Int32Array(2048).fill(-1);
  mask = 2047;

  #growTerms(): void {
    const next = this.termStart.length * 2;
    const growU32 = (a: Uint32Array) => {
      const b = new Uint32Array(next);
      b.set(a);
      return b;
    };
    this.termStart = growU32(this.termStart);
    this.termEnd = growU32(this.termEnd);
    this.termHash = growU32(this.termHash);
    this.termDf = growU32(this.termDf);
    const nextLast = new Int32Array(next).fill(-1);
    nextLast.set(this.termLastDoc);
    this.termLastDoc = nextLast;
  }

  #rehash(): void {
    const nextCap = this.slots.length * 2;
    const nextSlots = new Int32Array(nextCap).fill(-1);
    const mask = nextCap - 1;
    const hashes = this.termHash;
    for (let id = 0; id < this.count; id++) {
      let s = (hashes[id] ?? 0) & mask;
      while (nextSlots[s] !== -1) {
        s = (s + 1) & mask;
      }
      nextSlots[s] = id;
    }
    this.slots = nextSlots;
    this.mask = mask;
  }

  intern(bytes: Uint8Array, start: number, len: number, hash: number): number {
    const slots = this.slots;
    const mask = this.mask;
    const buf = this.buf;
    const tStart = this.termStart;
    const tEnd = this.termEnd;
    const tHash = this.termHash;
    let s = hash & mask;
    while (true) {
      const id = slots[s] ?? -1;
      if (id === -1) {
        break;
      }
      if (tHash[id] === hash) {
        const ts = tStart[id] ?? 0;
        if ((tEnd[id] ?? 0) - ts === len) {
          let match = true;
          for (let i = 0; i < len; i++) {
            if (buf[ts + i] !== bytes[start + i]) {
              match = false;
              break;
            }
          }
          if (match) {
            return id;
          }
        }
      }
      s = (s + 1) & mask;
    }
    const id = this.count++;
    if (id >= this.termStart.length) {
      this.#growTerms();
    }
    if (this.bufLen + len > this.buf.length) {
      const next = new Uint8Array(Math.max(this.buf.length * 2, this.bufLen + len + 1024));
      next.set(this.buf.subarray(0, this.bufLen));
      this.buf = next;
    }
    const off = this.bufLen;
    this.buf.set(bytes.subarray(start, start + len), off);
    this.bufLen = off + len;
    this.termStart[id] = off;
    this.termEnd[id] = off + len;
    this.termHash[id] = hash;
    this.slots[s] = id;
    if (this.count * 10 >= this.slots.length * 7) {
      this.#rehash();
    }
    return id;
  }
}

/** Builds a compact, immutable binary inverted-index segment from `rows`. */
export function buildSegment(rows: ReadonlyArray<SaidRow>): SaidSegment {
  const docCount = rows.length;
  const docId = new Uint32Array(docCount);
  const docAgent = new Uint32Array(docCount);
  const docEntry = new Uint32Array(docCount);
  const docPart = new Int32Array(docCount);
  const docAt = new Float64Array(docCount);
  const textOff = new Uint32Array(docCount + 1);

  const firstRow = rows[0];
  if (docCount === 0 || firstRow === undefined) {
    return {
      docCount: 0,
      chars: 0,
      firstId: 0,
      lastId: 0,
      agentIds: [],
      agentDocStart: new Uint32Array(1),
      docId,
      docAgent,
      docEntry,
      docPart,
      docAt,
      textBytes: new Uint8Array(0),
      textOff,
      termCount: 0,
      vocabBytes: new Uint8Array(0),
      vocabOff: new Uint32Array(1),
      prefix2: new Uint32Array(PREFIX2_SLOTS * 2),
      postBytes: new Uint8Array(0),
      postOff: new Uint32Array(1),
      denseSlot: new Int32Array(0),
      denseBits: new Uint32Array(0),
    };
  }

  const agentIds: Array<string> = [];
  const agentMap = new Map<string, number>();
  const agentGroups: Array<Array<number>> = [];
  let totalChars = 0;
  let firstId = firstRow[0];
  let lastId = firstId;

  for (let i = 0; i < docCount; i++) {
    const row = rows[i];
    if (row === undefined) {
      continue;
    }
    const id = row[0];
    if (id < firstId) {
      firstId = id;
    }
    if (id > lastId) {
      lastId = id;
    }
    totalChars += row[5].length;
    const aid = row[1];
    let aIdx = agentMap.get(aid);
    if (aIdx === undefined) {
      aIdx = agentIds.length;
      agentMap.set(aid, aIdx);
      agentIds.push(aid);
      agentGroups.push([i]);
    } else {
      agentGroups[aIdx]?.push(i);
    }
  }

  const agentCount = agentIds.length;
  const agentDocStart = new Uint32Array(agentCount + 1);
  const groupedRowIdx = new Uint32Array(docCount);
  let gPos = 0;
  for (let a = 0; a < agentCount; a++) {
    agentDocStart[a] = gPos;
    const group = agentGroups[a] ?? [];
    let sorted = true;
    for (let j = 1; j < group.length; j++) {
      const cur = rows[group[j] ?? 0];
      const prev = rows[group[j - 1] ?? 0];
      if (cur !== undefined && prev !== undefined && cur[2] < prev[2]) {
        sorted = false;
        break;
      }
    }
    if (!sorted) {
      group.sort((x, y) => (rows[x]?.[2] ?? 0) - (rows[y]?.[2] ?? 0));
    }
    for (const rowIndex of group) {
      groupedRowIdx[gPos++] = rowIndex;
    }
  }
  agentDocStart[agentCount] = gPos;

  let textBuf = new Uint8Array(Math.max(64, totalChars + (totalChars >>> 3) + 64));
  let textPos = 0;

  const terms = new ByteTermTable();
  const postings = new PostingBuilder(Math.max(256, totalChars >>> 4));
  let tokBuf = new Uint8Array(256);

  for (let a = 0; a < agentCount; a++) {
    const docFrom = agentDocStart[a] ?? 0;
    const docTo = agentDocStart[a + 1] ?? 0;
    for (let doc = docFrom; doc < docTo; doc++) {
      const row = rows[groupedRowIdx[doc] ?? 0];
      if (row === undefined) {
        continue;
      }
      const [id, , entry, part, at, rawText] = row;
      const isNonAscii = hasNonAscii(rawText);
      const text = isNonAscii ? rawText.normalize("NFC") : rawText;

      docId[doc] = id;
      docAgent[doc] = a;
      docEntry[doc] = entry;
      docPart[doc] = part ?? -1;
      docAt[doc] = at;

      const maxBytes = text.length * 3;
      if (textPos + maxBytes > textBuf.length) {
        const next = new Uint8Array(Math.max(textBuf.length * 2, textPos + maxBytes + 1024));
        next.set(textBuf.subarray(0, textPos));
        textBuf = next;
      }
      textOff[doc] = textPos;

      if (!isNonAscii) {
        const len = text.length;
        let tokLen = 0;
        let hash = 2_166_136_261;
        for (let i = 0; i <= len; i++) {
          let norm = SPACE;
          if (i < len) {
            const c = text.charCodeAt(i);
            textBuf[textPos + i] = c;
            norm = ASCII_NORM[c] ?? SPACE;
          }
          if (norm !== SPACE) {
            if (tokLen >= tokBuf.length) {
              const next = new Uint8Array(tokBuf.length * 2);
              next.set(tokBuf);
              tokBuf = next;
            }
            tokBuf[tokLen++] = norm;
            hash = Math.imul(hash ^ norm, 16_777_619) >>> 0;
          } else if (tokLen > 0) {
            const tid = terms.intern(tokBuf, 0, tokLen, hash);
            if (terms.termLastDoc[tid] !== doc) {
              terms.termLastDoc[tid] = doc;
              terms.termDf[tid] = (terms.termDf[tid] ?? 0) + 1;
              postings.push(tid, doc);
            }
            tokLen = 0;
            hash = 2_166_136_261;
          }
        }
        textPos += len;
      } else {
        const { written } = textEncoder.encodeInto(text, textBuf.subarray(textPos));
        textPos += written;
        const letters = lettersOf(text);
        const len = letters.length;
        let start = -1;
        for (let i = 0; i <= len; i++) {
          const isSpace = i === len || letters.charCodeAt(i) === SPACE;
          if (!isSpace) {
            if (start === -1) {
              start = i;
            }
          } else if (start !== -1) {
            const piece = letters.slice(start, i);
            const enc = textEncoder.encode(piece);
            let hash = 2_166_136_261;
            for (const byte of enc) {
              hash = Math.imul(hash ^ byte, 16_777_619) >>> 0;
            }
            const tid = terms.intern(enc, 0, enc.length, hash);
            if (terms.termLastDoc[tid] !== doc) {
              terms.termLastDoc[tid] = doc;
              terms.termDf[tid] = (terms.termDf[tid] ?? 0) + 1;
              postings.push(tid, doc);
            }
            start = -1;
          }
        }
      }
    }
  }
  textOff[docCount] = textPos;
  const textBytes = textBuf.slice(0, textPos);

  const termCount = terms.count;
  const tBuf = terms.buf;
  const tStart = terms.termStart;
  const tEnd = terms.termEnd;
  const tDf = terms.termDf;

  const order = Array.from({ length: termCount }, (_, i) => i);
  order.sort((a, b) =>
    compareUtf8(tBuf, tStart[a] ?? 0, tEnd[a] ?? 0, tBuf, tStart[b] ?? 0, tEnd[b] ?? 0),
  );

  const vocabBytes = new Uint8Array(terms.bufLen);
  const vocabOff = new Uint32Array(termCount + 1);
  const invOrder = new Uint32Array(termCount);
  const prefix2 = new Uint32Array(PREFIX2_SLOTS * 2);
  let vPos = 0;
  for (let sorted = 0; sorted < termCount; sorted++) {
    const orig = order[sorted] ?? 0;
    invOrder[orig] = sorted;
    const s = tStart[orig] ?? 0;
    const e = tEnd[orig] ?? 0;
    const len = e - s;
    vocabOff[sorted] = vPos;
    vocabBytes.set(tBuf.subarray(s, e), vPos);
    vPos += len;
    if (len >= 2) {
      const c0 = tBuf[s] ?? 255;
      const c1 = tBuf[s + 1] ?? 255;
      if (c0 < 128 && c1 < 128) {
        const i0 = CHAR36[c0] ?? 255;
        const i1 = CHAR36[c1] ?? 255;
        if (i0 < PREFIX2_RADIX && i1 < PREFIX2_RADIX) {
          const slot = (i0 * PREFIX2_RADIX + i1) * 2;
          if (prefix2[slot + 1] === 0) {
            prefix2[slot] = sorted;
          }
          prefix2[slot + 1] = sorted + 1;
        }
      }
    }
  }
  vocabOff[termCount] = vPos;

  const totalPostings = postings.length;
  const termStart = new Uint32Array(termCount + 1);
  let cursor = 0;
  for (let sorted = 0; sorted < termCount; sorted++) {
    termStart[sorted] = cursor;
    cursor += tDf[order[sorted] ?? 0] ?? 0;
  }
  termStart[termCount] = cursor;

  const writeCursor = termStart.slice(0, termCount);
  const sortedDocs = new Uint32Array(totalPostings);
  const pTerms = postings.termIds;
  const pDocs = postings.docIds;
  for (let i = 0; i < totalPostings; i++) {
    const sTerm = invOrder[pTerms[i] ?? 0] ?? 0;
    const dst = writeCursor[sTerm] ?? 0;
    writeCursor[sTerm] = dst + 1;
    sortedDocs[dst] = pDocs[i] ?? 0;
  }

  const bitWords = (docCount + 31) >>> 5;
  const denseMinDf = Math.max(256, bitWords * 2);
  let denseCount = 0;
  const denseSlot = new Int32Array(termCount).fill(-1);
  for (let sorted = 0; sorted < termCount; sorted++) {
    const df = (termStart[sorted + 1] ?? 0) - (termStart[sorted] ?? 0);
    if (df >= denseMinDf) {
      denseSlot[sorted] = denseCount++;
    }
  }
  const denseBits = new Uint32Array(denseCount * bitWords);

  const postOff = new Uint32Array(termCount + 1);
  let postBuf = new Uint8Array(Math.max(64, totalPostings * 2 + 64));
  let postPos = 0;
  for (let sorted = 0; sorted < termCount; sorted++) {
    postOff[sorted] = postPos;
    const from = termStart[sorted] ?? 0;
    const to = termStart[sorted + 1] ?? 0;
    const dSlot = denseSlot[sorted] ?? -1;
    if (dSlot !== -1) {
      const base = dSlot * bitWords;
      for (let i = from; i < to; i++) {
        const d = sortedDocs[i] ?? 0;
        const wordIdx = base + (d >>> 5);
        denseBits[wordIdx] = (denseBits[wordIdx] ?? 0) | (1 << (d & 31));
      }
      continue;
    }
    if (postPos + (to - from) * 5 > postBuf.length) {
      const next = new Uint8Array(Math.max(postBuf.length * 2, postPos + (to - from) * 5 + 1024));
      next.set(postBuf.subarray(0, postPos));
      postBuf = next;
    }
    let prev = 0;
    for (let i = from; i < to; i++) {
      const d = sortedDocs[i] ?? 0;
      let delta = i === from ? d : d - prev;
      prev = d;
      while (delta >= 0x80) {
        postBuf[postPos++] = (delta & 0x7f) | 0x80;
        delta >>>= 7;
      }
      postBuf[postPos++] = delta;
    }
  }
  postOff[termCount] = postPos;
  const postBytes = postBuf.slice(0, postPos);

  return {
    docCount,
    chars: totalChars,
    firstId,
    lastId,
    agentIds,
    agentDocStart,
    docId,
    docAgent,
    docEntry,
    docPart,
    docAt,
    textBytes,
    textOff,
    termCount,
    vocabBytes,
    vocabOff,
    prefix2,
    postBytes,
    postOff,
    denseSlot,
    denseBits,
  };
}

/** Rebuilds one compacted segment from multiple segments without re-fetching from the server. */
export function mergeSegments(segments: ReadonlyArray<SaidSegment>): SaidSegment {
  const rows: Array<SaidRow> = [];
  for (const seg of segments) {
    for (let doc = 0; doc < seg.docCount; doc++) {
      const part = seg.docPart[doc] ?? -1;
      rows.push([
        seg.docId[doc] ?? 0,
        seg.agentIds[seg.docAgent[doc] ?? 0] ?? "",
        seg.docEntry[doc] ?? 0,
        part === -1 ? null : part,
        seg.docAt[doc] ?? 0,
        textDecoder.decode(seg.textBytes.subarray(seg.textOff[doc], seg.textOff[doc + 1])),
      ]);
    }
  }
  return buildSegment(rows);
}

type MountedSegment = {
  seg: SaidSegment;
  bitWords: number;
  agentMap: Uint32Array;
  bitsA: Uint32Array;
  bitsB: Uint32Array;
  bitsC: Uint32Array;
};

function decodeRangeIntoBits(
  seg: SaidSegment,
  bitWords: number,
  lo: number,
  hi: number,
  bits: Uint32Array,
): void {
  const { postBytes, postOff, denseSlot, denseBits } = seg;
  for (let term = lo; term < hi; term++) {
    const dSlot = denseSlot[term] ?? -1;
    if (dSlot !== -1) {
      const base = dSlot * bitWords;
      for (let i = 0; i < bitWords; i++) {
        bits[i] = (bits[i] ?? 0) | (denseBits[base + i] ?? 0);
      }
      continue;
    }
    let pos = postOff[term] ?? 0;
    const end = postOff[term + 1] ?? 0;
    let doc = 0;
    while (pos < end) {
      let b = postBytes[pos++] ?? 0;
      let delta = b & 0x7f;
      if (b >= 0x80) {
        let shift = 7;
        do {
          b = postBytes[pos++] ?? 0;
          delta |= (b & 0x7f) << shift;
          shift += 7;
        } while (b >= 0x80);
      }
      doc += delta;
      const w = doc >>> 5;
      bits[w] = (bits[w] ?? 0) | (1 << (doc & 31));
    }
  }
}

function decodeTermIntoBits(
  seg: SaidSegment,
  bitWords: number,
  term: number,
  bits: Uint32Array,
): void {
  const dSlot = seg.denseSlot[term] ?? -1;
  if (dSlot !== -1) {
    const base = dSlot * bitWords;
    const denseBits = seg.denseBits;
    for (let i = 0; i < bitWords; i++) {
      bits[i] = (bits[i] ?? 0) | (denseBits[base + i] ?? 0);
    }
    return;
  }
  const { postBytes, postOff } = seg;
  let pos = postOff[term] ?? 0;
  const end = postOff[term + 1] ?? 0;
  let doc = 0;
  while (pos < end) {
    let b = postBytes[pos++] ?? 0;
    let delta = b & 0x7f;
    if (b >= 0x80) {
      let shift = 7;
      do {
        b = postBytes[pos++] ?? 0;
        delta |= (b & 0x7f) << shift;
        shift += 7;
      } while (b >= 0x80);
    }
    doc += delta;
    const w = doc >>> 5;
    bits[w] = (bits[w] ?? 0) | (1 << (doc & 31));
  }
}

function segmentDocText(seg: SaidSegment, doc: number): string {
  return textDecoder.decode(seg.textBytes.subarray(seg.textOff[doc], seg.textOff[doc + 1]));
}

function evalCompoundForm(
  seg: SaidSegment,
  bitWords: number,
  form: Form,
  outBits: Uint32Array,
  scratchBits: Uint32Array,
): void {
  const firstTerm = findExactTerm(seg, form.firstBytes);
  if (firstTerm === -1) {
    return;
  }
  const candBits = scratchBits;
  candBits.fill(0);
  decodeTermIntoBits(seg, bitWords, firstTerm, candBits);

  const others = form.othersBytes;
  const lastIdx = others.length - 1;
  const tempBits = new Uint32Array(bitWords);
  for (let i = 0; i <= lastIdx; i++) {
    const tokenBytes = others[i];
    if (tokenBytes === undefined) {
      continue;
    }
    if (i < lastIdx) {
      const term = findExactTerm(seg, tokenBytes);
      if (term === -1) {
        return;
      }
      tempBits.fill(0);
      decodeTermIntoBits(seg, bitWords, term, tempBits);
    } else {
      const [lo, hi] = findPrefixRange(seg, tokenBytes);
      if (lo >= hi) {
        return;
      }
      tempBits.fill(0);
      decodeRangeIntoBits(seg, bitWords, lo, hi, tempBits);
    }
    let any = 0;
    for (let w = 0; w < bitWords; w++) {
      const v = (candBits[w] ?? 0) & (tempBits[w] ?? 0);
      candBits[w] = v;
      any |= v;
    }
    if (any === 0) {
      return;
    }
  }
  const { textBytes, textOff } = seg;
  const asciiForm = form.isAscii;
  for (let w = 0; w < bitWords; w++) {
    let word = candBits[w] ?? 0;
    while (word !== 0) {
      const lowbit = word & -word;
      const bit = 31 - Math.clz32(lowbit);
      const doc = (w << 5) | bit;
      word ^= lowbit;
      if (asciiForm) {
        const fast = matchAsciiCompoundBytes(
          textBytes,
          textOff[doc] ?? 0,
          textOff[doc + 1] ?? 0,
          form,
        );
        if (fast === true) {
          outBits[w] = (outBits[w] ?? 0) | lowbit;
          continue;
        }
        if (fast === false) {
          continue;
        }
      }
      if (placeOf(lettersOf(segmentDocText(seg, doc)), form) !== undefined) {
        outBits[w] = (outBits[w] ?? 0) | lowbit;
      }
    }
  }
}

/** What was said in the owner's own threads, in a flat binary inverted index searched as `SaidIndex` in `src/said.ts` does. */
export class SaidTexts {
  #segments: Array<MountedSegment> = [];
  #size = 0;

  #agentIds: Array<string> = [];
  #agentMap = new Map<string, number>();
  #agentCount = new Uint32Array(64);
  #agentFirstEntry = new Uint32Array(64);
  #agentInvSqrt = new Float64Array(64);

  #hitTimes = new Uint32Array(64);
  #hitAsked = new Uint8Array(64);
  #hitNewestEntry = new Uint32Array(64);
  #hitNewestSeg = new Uint32Array(64);
  #hitNewestDoc = new Uint32Array(64);
  #touchedAgents = new Uint32Array(64);
  #agentWordCount = new Uint32Array(64);
  #agentWordStamp = new Uint32Array(64);
  #apartBestHas = new Uint32Array(64);
  #apartBestSeg = new Uint32Array(64);
  #apartBestDoc = new Uint32Array(64);
  #apartBestAt = new Float64Array(64);

  get size(): number {
    return this.#size;
  }

  get segmentCount(): number {
    return this.#segments.length;
  }

  #ensureAgentCapacity(needed: number): void {
    if (needed <= this.#agentCount.length) {
      return;
    }
    let cap = this.#agentCount.length;
    while (cap < needed) {
      cap *= 2;
    }
    const growU32 = (old: Uint32Array) => {
      const next = new Uint32Array(cap);
      next.set(old);
      return next;
    };
    const growF64 = (old: Float64Array) => {
      const next = new Float64Array(cap);
      next.set(old);
      return next;
    };
    this.#agentCount = growU32(this.#agentCount);
    this.#agentFirstEntry = growU32(this.#agentFirstEntry);
    this.#agentInvSqrt = growF64(this.#agentInvSqrt);
    this.#hitTimes = new Uint32Array(cap);
    this.#hitAsked = new Uint8Array(cap);
    this.#hitNewestEntry = new Uint32Array(cap);
    this.#hitNewestSeg = new Uint32Array(cap);
    this.#hitNewestDoc = new Uint32Array(cap);
    this.#touchedAgents = new Uint32Array(cap);
    this.#agentWordCount = new Uint32Array(cap);
    this.#agentWordStamp = new Uint32Array(cap);
    this.#apartBestHas = new Uint32Array(cap);
    this.#apartBestSeg = new Uint32Array(cap);
    this.#apartBestDoc = new Uint32Array(cap);
    this.#apartBestAt = new Float64Array(cap);
  }

  clear(): void {
    this.#segments = [];
    this.#size = 0;
    this.#agentIds = [];
    this.#agentMap.clear();
  }

  /** Replaces all segments (e.g. after background compaction). */
  setSegments(segments: ReadonlyArray<SaidSegment>): void {
    this.clear();
    for (const seg of segments) {
      this.addSegment(seg);
    }
  }

  /** Mounts a prebuilt binary segment in O(segment.agentIds.length) time (~0.01 ms). */
  addSegment(seg: SaidSegment): void {
    if (seg.docCount === 0) {
      return;
    }
    const localAgents = seg.agentIds;
    const docStart = seg.agentDocStart;
    const docEntry = seg.docEntry;
    const agentMap = new Uint32Array(localAgents.length);
    for (let i = 0; i < localAgents.length; i++) {
      const id = localAgents[i];
      if (id === undefined) {
        continue;
      }
      const start = docStart[i] ?? 0;
      const count = (docStart[i + 1] ?? 0) - start;
      const firstEntry = docEntry[start] ?? 0;
      let g = this.#agentMap.get(id);
      if (g === undefined) {
        g = this.#agentIds.length;
        this.#ensureAgentCapacity(g + 1);
        this.#agentMap.set(id, g);
        this.#agentIds.push(id);
        this.#agentCount[g] = count;
        this.#agentFirstEntry[g] = firstEntry;
      } else {
        this.#agentCount[g] = (this.#agentCount[g] ?? 0) + count;
        if (firstEntry < (this.#agentFirstEntry[g] ?? Number.POSITIVE_INFINITY)) {
          this.#agentFirstEntry[g] = firstEntry;
        }
      }
      this.#agentInvSqrt[g] = 1 / Math.sqrt(this.#agentCount[g] ?? 1);
      agentMap[i] = g;
    }
    const bitWords = (seg.docCount + 31) >>> 5;
    this.#segments.push({
      seg,
      bitWords,
      agentMap,
      bitsA: new Uint32Array(bitWords),
      bitsB: new Uint32Array(bitWords),
      bitsC: new Uint32Array(bitWords),
    });
    this.#size += seg.docCount;
  }

  add(rows: ReadonlyArray<SaidRow>, _letters?: ReadonlyArray<string>): void {
    if (rows.length === 0) {
      return;
    }
    this.addSegment(buildSegment(rows));
  }

  search(text: string, now = Date.now()): Array<Found> {
    if (this.#size === 0) {
      return [];
    }
    const words = searchedWords(wordsOf(text));
    if (words.length === 0) {
      return [];
    }
    const allForms = words.map(formsOf);
    if (allForms.some((forms) => forms.length === 0)) {
      return [];
    }
    const wordCount = allForms.length;
    const hitTimes = this.#hitTimes;
    const hitAsked = this.#hitAsked;
    const hitNewestEntry = this.#hitNewestEntry;
    const hitNewestSeg = this.#hitNewestSeg;
    const hitNewestDoc = this.#hitNewestDoc;
    const touchedAgents = this.#touchedAgents;
    const agentFirstEntry = this.#agentFirstEntry;
    let touchedCount = 0;

    for (let sIdx = 0; sIdx < this.#segments.length; sIdx++) {
      const mounted = this.#segments[sIdx];
      if (mounted === undefined) {
        continue;
      }
      const { seg, bitWords, agentMap, bitsA, bitsB, bitsC } = mounted;
      const { postOff, denseSlot, docEntry, agentDocStart } = seg;

      type WordPlan = {
        forms: Array<Form>;
        ranges: Array<[number, number] | null>;
        estBytes: number;
      };
      const plans: Array<WordPlan> = [];
      let impossible = false;
      for (const forms of allForms) {
        const ranges: Array<[number, number] | null> = [];
        let estBytes = 0;
        let hasAny = false;
        for (const form of forms) {
          if (form.others.length === 0) {
            const range = findPrefixRange(seg, form.firstBytes);
            ranges.push(range);
            if (range[0] < range[1]) {
              hasAny = true;
              estBytes += (postOff[range[1]] ?? 0) - (postOff[range[0]] ?? 0);
              for (let t = range[0]; t < range[1]; t++) {
                if (denseSlot[t] !== -1) {
                  estBytes += bitWords * 4;
                }
              }
            }
          } else {
            ranges.push(null);
            const firstTerm = findExactTerm(seg, form.firstBytes);
            if (firstTerm !== -1) {
              hasAny = true;
              estBytes +=
                denseSlot[firstTerm] !== -1
                  ? bitWords * 4
                  : (postOff[firstTerm + 1] ?? 0) - (postOff[firstTerm] ?? 0);
            }
          }
        }
        if (!hasAny) {
          impossible = true;
          break;
        }
        plans.push({ forms, ranges, estBytes });
      }
      if (impossible || plans.length === 0) {
        continue;
      }
      if (plans.length > 1) {
        plans.sort((a, b) => a.estBytes - b.estBytes);
      }

      const fillPlan = (plan: WordPlan, target: Uint32Array) => {
        target.fill(0);
        for (let f = 0; f < plan.forms.length; f++) {
          const range = plan.ranges[f];
          const form = plan.forms[f];
          if (range !== null && range !== undefined) {
            if (range[0] < range[1]) {
              decodeRangeIntoBits(seg, bitWords, range[0], range[1], target);
            }
          } else if (form !== undefined) {
            evalCompoundForm(seg, bitWords, form, target, bitsC);
          }
        }
      };

      const firstPlan = plans[0];
      if (firstPlan === undefined) {
        continue;
      }
      fillPlan(firstPlan, bitsA);

      let hasSurvivors = true;
      for (let w = 1; w < plans.length; w++) {
        const plan = plans[w];
        if (plan === undefined) {
          continue;
        }
        fillPlan(plan, bitsB);
        let any = 0;
        for (let i = 0; i < bitWords; i++) {
          const v = (bitsA[i] ?? 0) & (bitsB[i] ?? 0);
          bitsA[i] = v;
          any |= v;
        }
        if (any === 0) {
          hasSurvivors = false;
          break;
        }
      }
      if (!hasSurvivors) {
        continue;
      }

      const localAgentCount = seg.agentIds.length;
      for (let a = 0; a < localAgentCount; a++) {
        const start = agentDocStart[a] ?? 0;
        const end = agentDocStart[a + 1] ?? 0;
        const w0 = start >>> 5;
        const w1 = (end - 1) >>> 5;
        const startBit = start & 31;
        const mask0 = (~0 << startBit) >>> 0;
        const endBit = end & 31;
        const mask1 = endBit === 0 ? 0xff_ff_ff_ff : ((1 << endBit) - 1) >>> 0;

        let times = 0;
        let lastW = -1;
        let lastV = 0;
        if (w0 === w1) {
          const v = ((bitsA[w0] ?? 0) & mask0 & mask1) >>> 0;
          if (v === 0) {
            continue;
          }
          times = popcount32(v);
          lastW = w0;
          lastV = v;
        } else {
          const v0 = ((bitsA[w0] ?? 0) & mask0) >>> 0;
          if (v0 !== 0) {
            times = popcount32(v0);
            lastW = w0;
            lastV = v0;
          }
          for (let w = w0 + 1; w < w1; w++) {
            const v = bitsA[w] ?? 0;
            if (v !== 0) {
              times += popcount32(v);
              lastW = w;
              lastV = v;
            }
          }
          const v1 = ((bitsA[w1] ?? 0) & mask1) >>> 0;
          if (v1 !== 0) {
            times += popcount32(v1);
            lastW = w1;
            lastV = v1;
          }
          if (times === 0) {
            continue;
          }
        }

        const newestDoc = (lastW << 5) + 31 - Math.clz32(lastV);
        const newestEntry = docEntry[newestDoc] ?? 0;
        const g = agentMap[a] ?? 0;
        const asked =
          (((bitsA[w0] ?? 0) >>> startBit) & 1) !== 0 && docEntry[start] === agentFirstEntry[g]
            ? 1
            : 0;
        if (hitTimes[g] === 0) {
          touchedAgents[touchedCount++] = g;
          hitTimes[g] = times;
          hitAsked[g] = asked;
          hitNewestEntry[g] = newestEntry;
          hitNewestSeg[g] = sIdx;
          hitNewestDoc[g] = newestDoc;
        } else {
          hitTimes[g] = (hitTimes[g] ?? 0) + times;
          hitAsked[g] = (hitAsked[g] ?? 0) | asked;
          if (newestEntry > (hitNewestEntry[g] ?? 0)) {
            hitNewestEntry[g] = newestEntry;
            hitNewestSeg[g] = sIdx;
            hitNewestDoc[g] = newestDoc;
          }
        }
      }
    }

    type Winner = { g: number; segIdx: number; doc: number; at: number; weight: number };
    const winners: Array<Winner> = [];
    const invSqrt = this.#agentInvSqrt;
    for (let i = 0; i < touchedCount; i++) {
      const g = touchedAgents[i] ?? 0;
      const segIdx = hitNewestSeg[g] ?? 0;
      const doc = hitNewestDoc[g] ?? 0;
      const at = this.#segments[segIdx]?.seg.docAt[doc] ?? 0;
      const base = (hitTimes[g] ?? 0) * (invSqrt[g] ?? 0) + (hitAsked[g] === 1 ? ASKED_WEIGHT : 0);
      const weight = base / (1 + (now - at) / HALF_AS_MUCH_MS);
      winners.push({ g, segIdx, doc, at, weight });
      hitTimes[g] = 0;
    }
    winners.sort((a, b) => b.weight - a.weight || b.at - a.at);
    const shownCount = Math.min(MOST_FOUND, winners.length);
    const results: Array<{ segIdx: number; doc: number }> = [];
    for (let i = 0; i < shownCount; i++) {
      const w = winners[i];
      if (w !== undefined) {
        results.push({ segIdx: w.segIdx, doc: w.doc });
      }
    }

    const rest = MOST_FOUND - shownCount;
    if (wordCount > 1 && rest > 0) {
      const excluded = new Uint8Array(this.#agentIds.length);
      for (let i = 0; i < shownCount; i++) {
        const w = winners[i];
        if (w !== undefined) {
          excluded[w.g] = 1;
        }
      }
      this.#apart(allForms, excluded, rest, results);
    }

    const found: Array<Found> = [];
    for (const { segIdx, doc } of results) {
      const seg = this.#segments[segIdx]?.seg;
      if (seg === undefined) {
        continue;
      }
      const said = segmentDocText(seg, doc);
      const part = seg.docPart[doc] ?? -1;
      found.push({
        agentId: seg.agentIds[seg.docAgent[doc] ?? 0] ?? "",
        row: rowKey(seg.docEntry[doc] ?? 0, part === -1 ? null : part),
        at: seg.docAt[doc] ?? 0,
        excerpt: excerptOf(said, lettersOf(said), allForms),
      });
    }
    return found;
  }

  #apart(
    allForms: ReadonlyArray<Array<Form>>,
    excluded: Uint8Array,
    most: number,
    out: Array<{ segIdx: number; doc: number }>,
  ): void {
    const wordCount = allForms.length;
    const agentWordCount = this.#agentWordCount;
    const agentWordStamp = this.#agentWordStamp;
    const totalAgents = this.#agentIds.length;
    agentWordCount.fill(0, 0, totalAgents);
    agentWordStamp.fill(0, 0, totalAgents);

    for (let w = 0; w < wordCount; w++) {
      const stamp = w + 1;
      const forms = allForms[w];
      if (forms === undefined) {
        continue;
      }
      for (const mounted of this.#segments) {
        const { seg, bitWords, agentMap, bitsA, bitsC } = mounted;
        const { agentDocStart } = seg;
        bitsA.fill(0);
        for (const form of forms) {
          if (form.others.length === 0) {
            const [lo, hi] = findPrefixRange(seg, form.firstBytes);
            if (lo < hi) {
              decodeRangeIntoBits(seg, bitWords, lo, hi, bitsA);
            }
          } else {
            evalCompoundForm(seg, bitWords, form, bitsA, bitsC);
          }
        }
        const localAgentCount = seg.agentIds.length;
        for (let a = 0; a < localAgentCount; a++) {
          const g = agentMap[a] ?? 0;
          if (excluded[g] !== 0 || agentWordStamp[g] === stamp) {
            continue;
          }
          const start = agentDocStart[a] ?? 0;
          const end = agentDocStart[a + 1] ?? 0;
          const w0 = start >>> 5;
          const w1 = (end - 1) >>> 5;
          const mask0 = (~0 << (start & 31)) >>> 0;
          const endBit = end & 31;
          const mask1 = endBit === 0 ? 0xff_ff_ff_ff : ((1 << endBit) - 1) >>> 0;
          let has = false;
          if (w0 === w1) {
            has = ((bitsA[w0] ?? 0) & mask0 & mask1) !== 0;
          } else if (((bitsA[w0] ?? 0) & mask0) !== 0 || ((bitsA[w1] ?? 0) & mask1) !== 0) {
            has = true;
          } else {
            for (let k = w0 + 1; k < w1; k++) {
              if (bitsA[k] !== 0) {
                has = true;
                break;
              }
            }
          }
          if (has) {
            agentWordStamp[g] = stamp;
            agentWordCount[g] = (agentWordCount[g] ?? 0) + 1;
          }
        }
      }
    }

    const qualifying: Array<number> = [];
    for (let g = 0; g < totalAgents; g++) {
      if (agentWordCount[g] === wordCount) {
        qualifying.push(g);
      }
    }
    if (qualifying.length === 0) {
      return;
    }

    const apartBestHas = this.#apartBestHas;
    const apartBestSeg = this.#apartBestSeg;
    const apartBestDoc = this.#apartBestDoc;
    const apartBestAt = this.#apartBestAt;
    for (const g of qualifying) {
      apartBestHas[g] = 0;
    }

    for (let sIdx = 0; sIdx < this.#segments.length; sIdx++) {
      const mounted = this.#segments[sIdx];
      if (mounted === undefined) {
        continue;
      }
      const { seg, bitWords, agentMap, bitsA, bitsC } = mounted;
      const { docAgent, docAt } = seg;
      const docHas = new Uint8Array(seg.docCount);
      let anyTouched = false;
      for (const forms of allForms) {
        bitsA.fill(0);
        for (const form of forms) {
          if (form.others.length === 0) {
            const [lo, hi] = findPrefixRange(seg, form.firstBytes);
            if (lo < hi) {
              decodeRangeIntoBits(seg, bitWords, lo, hi, bitsA);
            }
          } else {
            evalCompoundForm(seg, bitWords, form, bitsA, bitsC);
          }
        }
        for (let i = 0; i < bitWords; i++) {
          let word = bitsA[i] ?? 0;
          while (word !== 0) {
            const lowbit = word & -word;
            const doc = (i << 5) | (31 - Math.clz32(lowbit));
            word ^= lowbit;
            const g = agentMap[docAgent[doc] ?? 0] ?? 0;
            if (agentWordCount[g] === wordCount) {
              docHas[doc] = (docHas[doc] ?? 0) + 1;
              anyTouched = true;
            }
          }
        }
      }
      if (!anyTouched) {
        continue;
      }
      for (let doc = 0; doc < seg.docCount; doc++) {
        const has = docHas[doc] ?? 0;
        if (has === 0) {
          continue;
        }
        const g = agentMap[docAgent[doc] ?? 0] ?? 0;
        if (has >= (apartBestHas[g] ?? 0)) {
          apartBestHas[g] = has;
          apartBestSeg[g] = sIdx;
          apartBestDoc[g] = doc;
          apartBestAt[g] = docAt[doc] ?? 0;
        }
      }
    }

    qualifying.sort(
      (a, b) =>
        (apartBestHas[b] ?? 0) - (apartBestHas[a] ?? 0) ||
        (apartBestAt[b] ?? 0) - (apartBestAt[a] ?? 0),
    );
    const take = Math.min(most, qualifying.length);
    for (let i = 0; i < take; i++) {
      const g = qualifying[i];
      if (g !== undefined) {
        out.push({ segIdx: apartBestSeg[g] ?? 0, doc: apartBestDoc[g] ?? 0 });
      }
    }
  }
}
