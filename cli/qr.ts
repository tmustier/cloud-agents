/**
 * Self-contained ISO/IEC 18004 QR Code encoder (Versions 1–10, Error Correction Level L, Byte mode)
 * for printing scannable phone pairing codes in the terminal without external dependencies.
 */

type VersionSpec = {
  version: number;
  size: number;
  totalCodewords: number;
  ecPerBlock: number;
  blocks: ReadonlyArray<{ count: number; dataCodewords: number }>;
  alignment: ReadonlyArray<number>;
  versionBits?: number;
};

const VERSIONS: ReadonlyArray<VersionSpec> = [
  {
    version: 1,
    size: 21,
    totalCodewords: 26,
    ecPerBlock: 7,
    blocks: [{ count: 1, dataCodewords: 19 }],
    alignment: [],
  },
  {
    version: 2,
    size: 25,
    totalCodewords: 44,
    ecPerBlock: 10,
    blocks: [{ count: 1, dataCodewords: 34 }],
    alignment: [6, 18],
  },
  {
    version: 3,
    size: 29,
    totalCodewords: 70,
    ecPerBlock: 15,
    blocks: [{ count: 1, dataCodewords: 55 }],
    alignment: [6, 22],
  },
  {
    version: 4,
    size: 33,
    totalCodewords: 100,
    ecPerBlock: 20,
    blocks: [{ count: 1, dataCodewords: 80 }],
    alignment: [6, 26],
  },
  {
    version: 5,
    size: 37,
    totalCodewords: 134,
    ecPerBlock: 26,
    blocks: [{ count: 1, dataCodewords: 108 }],
    alignment: [6, 30],
  },
  {
    version: 6,
    size: 41,
    totalCodewords: 172,
    ecPerBlock: 18,
    blocks: [{ count: 2, dataCodewords: 68 }],
    alignment: [6, 34],
  },
  {
    version: 7,
    size: 45,
    totalCodewords: 196,
    ecPerBlock: 20,
    blocks: [{ count: 2, dataCodewords: 78 }],
    alignment: [6, 22, 38],
    versionBits: 0x0_7c_94,
  },
  {
    version: 8,
    size: 49,
    totalCodewords: 242,
    ecPerBlock: 24,
    blocks: [{ count: 2, dataCodewords: 97 }],
    alignment: [6, 24, 42],
    versionBits: 0x0_85_bc,
  },
  {
    version: 9,
    size: 53,
    totalCodewords: 292,
    ecPerBlock: 30,
    blocks: [{ count: 2, dataCodewords: 116 }],
    alignment: [6, 26, 46],
    versionBits: 0x0_9a_99,
  },
  {
    version: 10,
    size: 57,
    totalCodewords: 346,
    ecPerBlock: 18,
    blocks: [
      { count: 2, dataCodewords: 68 },
      { count: 2, dataCodewords: 69 },
    ],
    alignment: [6, 28, 50],
    versionBits: 0x0_a4_d3,
  },
];

// GF(256) with ISO/IEC 18004 primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if ((x & 0x01_00) !== 0) {
      x ^= 0x01_1d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ (poly[j] ?? 0);
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j] ?? 0, root);
    }
    poly = next;
  }
  return poly;
}

export function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        rem[i] = (rem[i] ?? 0) ^ gfMul(gen[i + 1] ?? 0, factor);
      }
    }
  }
  return rem;
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const dataTotal = spec.blocks.reduce((sum, b) => sum + b.count * b.dataCodewords, 0);
    const countBits = spec.version <= 9 ? 8 : 16;
    const capacityBytes = Math.floor((dataTotal * 8 - 4 - countBits) / 8);
    if (byteLength <= capacityBytes) {
      return spec;
    }
  }
  throw new Error(`QR payload too long (${byteLength} bytes; max 271)`);
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataTotal = spec.blocks.reduce((sum, b) => sum + b.count * b.dataCodewords, 0);
  const bits: Array<number> = [];
  const pushBits = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }
  const maxBits = dataTotal * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  const out = new Uint8Array(dataTotal);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) {
      byte = (byte << 1) | (bits[i + j] ?? 0);
    }
    out[idx++] = byte;
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (idx < dataTotal) {
    out[idx++] = pads[padIdx++ % 2] ?? 0xec;
  }
  return out;
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataBlocks: Array<Uint8Array> = [];
  const ecBlocks: Array<Uint8Array> = [];
  let offset = 0;
  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i++) {
      const slice = data.subarray(offset, offset + group.dataCodewords);
      offset += group.dataCodewords;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }
  }
  const out = new Uint8Array(spec.totalCodewords);
  let outIdx = 0;
  const maxData = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        out[outIdx++] = block[i] ?? 0;
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      out[outIdx++] = block[i] ?? 0;
    }
  }
  return out;
}

function formatBitsForMask(mask: number): number {
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if (((rem >>> bit) & 1) !== 0) {
      rem ^= 0x05_37 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x54_12;
}

function maskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function setCell(grid: Array<Uint8Array>, r: number, c: number, value: number): void {
  const row = grid[r];
  if (row !== undefined && c >= 0 && c < row.length) {
    row[c] = value;
  }
}

function penalty(modules: ReadonlyArray<Uint8Array>): number {
  const size = modules.length;
  let score = 0;
  let dark = 0;
  for (let r = 0; r < size; r++) {
    let runColor = -1;
    let runLen = 0;
    for (let c = 0; c < size; c++) {
      const bit = modules[r]?.[c] ?? 0;
      dark += bit;
      if (bit === runColor) {
        runLen++;
        if (runLen === 5) {
          score += 3;
        } else if (runLen > 5) {
          score += 1;
        }
      } else {
        runColor = bit;
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = -1;
    let runLen = 0;
    for (let r = 0; r < size; r++) {
      const bit = modules[r]?.[c] ?? 0;
      if (bit === runColor) {
        runLen++;
        if (runLen === 5) {
          score += 3;
        } else if (runLen > 5) {
          score += 1;
        }
      } else {
        runColor = bit;
        runLen = 1;
      }
    }
  }
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const a = modules[r]?.[c] ?? 0;
      if (
        a === (modules[r]?.[c + 1] ?? 0) &&
        a === (modules[r + 1]?.[c] ?? 0) &&
        a === (modules[r + 1]?.[c + 1] ?? 0)
      ) {
        score += 3;
      }
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  score += k * 10;
  return score;
}

/** Encodes `text` into a square boolean matrix (`true` = dark module). */
export function encodeQrMatrix(text: string): Array<Array<boolean>> {
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersion(bytes.length);
  const codewords = interleaveCodewords(encodeDataCodewords(bytes, spec), spec);
  const size = spec.size;

  const base = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r: number, c: number, dark: boolean) => {
    setCell(base, r, c, dark ? 1 : 0);
    setCell(reserved, r, c, 1);
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(top + dr, left + dc, inside && (border || center));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      if ((reserved[r]?.[c] ?? 0) !== 0) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false);
      setFn(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFn(8, i, false);
    setFn(i, 8, false);
  }
  setFn(size - 8, 8, true);

  if (spec.versionBits !== undefined) {
    for (let i = 0; i < 18; i++) {
      const bit = ((spec.versionBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) {
      col--;
    }
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (let offset = 0; offset < 2; offset++) {
        const c = col - offset;
        if ((reserved[row]?.[c] ?? 0) !== 0) {
          continue;
        }
        const dark =
          bitIndex < totalBits
            ? (((codewords[bitIndex >>> 3] ?? 0) >>> (7 - (bitIndex & 7))) & 1) === 1
            : false;
        bitIndex++;
        setCell(base, row, c, dark ? 1 : 0);
      }
    }
    upward = !upward;
  }

  let bestScore = Infinity;
  let best: Array<Uint8Array> = base;
  for (let mask = 0; mask < 8; mask++) {
    const trial = base.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      const trialRow = trial[r];
      if (trialRow === undefined) {
        continue;
      }
      for (let c = 0; c < size; c++) {
        if ((reserved[r]?.[c] ?? 0) === 0 && maskCondition(mask, r, c)) {
          trialRow[c] = (trialRow[c] ?? 0) ^ 1;
        }
      }
    }
    const fmt = formatBitsForMask(mask);
    const bit = (i: number) => (fmt >>> i) & 1;
    for (let i = 0; i <= 5; i++) {
      setCell(trial, i, 8, bit(i));
    }
    setCell(trial, 7, 8, bit(6));
    setCell(trial, 8, 8, bit(7));
    setCell(trial, 8, 7, bit(8));
    for (let i = 9; i < 15; i++) {
      setCell(trial, 8, 14 - i, bit(i));
    }
    for (let i = 0; i < 8; i++) {
      setCell(trial, 8, size - 1 - i, bit(i));
    }
    for (let i = 8; i < 15; i++) {
      setCell(trial, size - 15 + i, 8, bit(i));
    }
    setCell(trial, size - 8, 8, 1);

    const score = penalty(trial);
    if (score < bestScore) {
      bestScore = score;
      best = trial;
    }
  }

  return best.map((row) => Array.from(row, (v) => v === 1));
}

/**
 * Renders `text` as a compact terminal QR code using Unicode half-blocks (`█`, `▀`, `▄`, ` `)
 * with a 2-module quiet zone so phone cameras scan it reliably.
 */
export function renderQrTerminal(text: string): string {
  const matrix = encodeQrMatrix(text);
  const quiet = 2;
  const width = matrix.length + quiet * 2;
  const isDark = (r: number, c: number): boolean => {
    const mr = r - quiet;
    const mc = c - quiet;
    if (mr < 0 || mc < 0 || mr >= matrix.length || mc >= matrix.length) {
      return false;
    }
    return matrix[mr]?.[mc] === true;
  };
  const lines: Array<string> = [];
  for (let r = 0; r < width; r += 2) {
    let line = "";
    for (let c = 0; c < width; c++) {
      const top = isDark(r, c);
      const bottom = r + 1 < width ? isDark(r + 1, c) : false;
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(line);
  }
  return lines.join("\n");
}
