import wasm from "./ghosttyvt.wasm?url";

const HEADER_WORDS = 16;
export const CELL_WORDS = 4;
const TEXT_POOL = 0x80_00_00_00;
const HAS_COLOR = 0x01_00_00_00;
const SCRATCH_BYTES = 64 * 1024;

/** https://ghostty.org/docs/vt/csi/decset */
export const MODE = {
  applicationCursor: 1,
  mouseClicks: 1000,
  mouseDrags: 1002,
  mouseMotion: 1003,
  mouseSgr: 1006,
  alternateScreen: 1049,
  bracketedPaste: 2004,
} as const;

/** What `vt-blood/lib.blood` exports. */
type Exports = {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  ghostty_wasm_alloc: (length: number) => number;
  ghostty_wasm_free: (at: number, length: number) => void;
  rv_new: () => number;
  rv_free: (rv: number) => void;
  rv_init_blank: (rv: number, cols: number, rows: number) => number;
  rv_write: (rv: number, at: number, length: number) => void;
  rv_take_replies: (rv: number, length: number) => number;
  rv_resize: (rv: number, cols: number, rows: number, width: number, height: number) => number;
  rv_scroll: (rv: number, by: number) => void;
  rv_mode: (rv: number, mode: number, isAnsi: boolean) => number;
  rv_render: (rv: number) => number;
  rv_scrollback_rows: (rv: number) => number;
  rv_set_theme: (
    rv: number,
    foreground: number,
    background: number,
    cursor: number,
    palette: number,
    length: number,
  ) => number;
};

function isExports(value: WebAssembly.Exports): value is WebAssembly.Exports & Exports {
  return typeof value["memory"] === "object" && typeof value["rv_take_replies"] === "function";
}

let compiled: Promise<WebAssembly.Module> | undefined;

/** Reads the terminal's code once, and again after it couldn't be reached. */
function code(): Promise<WebAssembly.Module> {
  compiled ??= fetch(wasm)
    .then(async (answer) => WebAssembly.compile(await answer.arrayBuffer()))
    .catch((error: unknown) => {
      compiled = undefined;
      throw error;
    });
  return compiled;
}

export type Frame = {
  cols: number;
  rows: number;
  /** `CELL_WORDS` for each cell. */
  cells: Uint32Array;
  text: (cell: number) => string;
  background: string;
  foreground: string;
  cursor?: { x: number; y: number; color: string | undefined };
};

export const hex = (color: number): string =>
  `#${(color & 0xff_ff_ff).toString(16).padStart(6, "0")}`;
export const colorOf = (word: number): string | undefined =>
  (word & HAS_COLOR) === 0 ? undefined : hex(word);

const colorWord = (color: string): number => Number.parseInt(color.slice(1), 16) | HAS_COLOR;

/** As `.terminal` has them in `terminal.css`. */
const FOREGROUND = "#dfe1e8";
const BACKGROUND = "#14151a";

/** A terminal as Ghostty emulates it. */
export class GhosttyTerminal {
  readonly #of: Exports;
  readonly #rv: number;
  readonly #scratch: number;

  static async load(): Promise<GhosttyTerminal> {
    const { exports } = await WebAssembly.instantiate(await code(), { env: { log: () => {} } });
    if (!isExports(exports)) {
      throw new Error("The terminal's code is incomplete");
    }
    exports.__wasm_call_ctors?.();
    return new GhosttyTerminal(exports);
  }

  private constructor(of: Exports) {
    this.#of = of;
    this.#rv = of.rv_new();
    this.#scratch = of.ghostty_wasm_alloc(SCRATCH_BYTES);
  }

  /** Starts over, with nothing on screen. */
  blank(cols: number, rows: number): void {
    this.#of.rv_init_blank(this.#rv, cols, rows);
    this.#of.rv_set_theme(this.#rv, colorWord(FOREGROUND), colorWord(BACKGROUND), 0, 0, 0);
  }

  write(bytes: Uint8Array): void {
    for (let from = 0; from < bytes.length; from += SCRATCH_BYTES) {
      const part = bytes.subarray(from, from + SCRATCH_BYTES);
      new Uint8Array(this.#of.memory.buffer).set(part, this.#scratch);
      this.#of.rv_write(this.#rv, this.#scratch, part.length);
    }
  }

  resize(cols: number, rows: number, width: number, height: number): void {
    this.#of.rv_resize(this.#rv, cols, rows, width, height);
  }

  /** What the terminal answers programs that asked it something, since this was last read. */
  replies(): Uint8Array<ArrayBuffer> {
    const at = this.#of.rv_take_replies(this.#rv, this.#scratch);
    const [length = 0] = new Uint32Array(this.#of.memory.buffer, this.#scratch, 1);
    return new Uint8Array(this.#of.memory.buffer, at, length).slice();
  }

  /** Whether a private mode is on. */
  is(mode: (typeof MODE)[keyof typeof MODE]): boolean {
    return this.#of.rv_mode(this.#rv, mode, false) === 1;
  }

  /** The rows above the screen. */
  get history(): number {
    return this.#of.rv_scrollback_rows(this.#rv);
  }

  /** Shows the rows that end `rows` above the newest. */
  look(rows: number): void {
    this.#of.rv_scroll(this.#rv, 0);
    if (rows > 0) {
      this.#of.rv_scroll(this.#rv, -rows);
    }
  }

  /** What to draw, which holds until the terminal is next used. */
  frame(): Frame | undefined {
    const at = this.#of.rv_render(this.#rv);
    if (at === 0) {
      return undefined;
    }
    const words = new Uint32Array(this.#of.memory.buffer, at);
    const [
      cols = 0,
      rows = 0,
      flags = 0,
      x = 0,
      y = 0,
      ,
      background = 0,
      foreground = 0,
      cursor = 0,
    ] = words;
    return {
      cols,
      rows,
      cells: words.subarray(HEADER_WORDS, HEADER_WORDS + cols * rows * CELL_WORDS),
      text: (cell) => {
        if (cell === 0) {
          return " ";
        }
        if (cell < TEXT_POOL) {
          return String.fromCodePoint(cell);
        }
        const from = cell - TEXT_POOL;
        return String.fromCodePoint(...words.subarray(from + 1, from + 1 + (words[from] ?? 0)));
      },
      background: hex(background),
      foreground: hex(foreground),
      ...((flags & 1) === 1 && { cursor: { x, y, color: colorOf(cursor) } }),
    };
  }

  free(): void {
    this.#of.rv_free(this.#rv);
  }
}
