import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { CELL_WORDS, colorOf, GhosttyTerminal, MODE } from "../web/terminal/ghostty.ts";

const wasmBytes = readFileSync(join(import.meta.dirname, "../web/terminal/ghosttyvt.wasm"));
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ESC = "\u001b";

function rowText(terminal: GhosttyTerminal, row: number): string {
  const frame = terminal.frame();
  expect(frame).toBeDefined();
  if (frame === undefined) {
    return "";
  }
  let out = "";
  for (let col = 0; col < frame.cols; col += 1) {
    const offset = (row * frame.cols + col) * CELL_WORDS;
    const cell = frame.cells[offset] ?? 0;
    const flags = frame.cells[offset + 3] ?? 0;
    const width = (flags >>> 16) & 0x3;
    if (width === 2) {
      continue;
    }
    out += frame.text(cell);
  }
  return out.trimEnd();
}

describe("Blood pkg/vt terminal Wasm", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders ANSI truecolor, wide CJK/emoji, alt-screen, scrollback, reflow, and replies", async () => {
    vi.stubGlobal("fetch", async () => new Response(wasmBytes));
    const terminal = await GhosttyTerminal.load();
    try {
      terminal.blank(20, 4);
      terminal.write(
        encoder.encode(
          `${ESC}[38;2;255;128;64mHi \u4e2d\u6587 \u{1f468}\u200d\u{1f469}\u200d\u{1f467}${ESC}[0m`,
        ),
      );
      const first = terminal.frame();
      expect(first).toBeDefined();
      expect(first?.cols).toBe(20);
      expect(first?.rows).toBe(4);
      expect(colorOf(first?.cells[1] ?? 0)).toBe("#ff8040");
      expect(rowText(terminal, 0)).toBe("Hi \u4e2d\u6587 \u{1f468}\u200d\u{1f469}\u200d\u{1f467}");

      terminal.write(encoder.encode(`${ESC}[?1049h${ESC}[H${ESC}[?1000h${ESC}[?2004hALT`));
      expect(terminal.is(MODE.alternateScreen)).toBe(true);
      expect(terminal.is(MODE.mouseClicks)).toBe(true);
      expect(terminal.is(MODE.bracketedPaste)).toBe(true);
      expect(rowText(terminal, 0)).toBe("ALT");

      terminal.write(encoder.encode(`${ESC}[?1049l`));
      expect(terminal.is(MODE.alternateScreen)).toBe(false);
      expect(rowText(terminal, 0)).toContain("Hi \u4e2d\u6587");

      terminal.write(encoder.encode("\r\nL1\r\nL2\r\nL3\r\nL4\r\nL5"));
      expect(terminal.history).toBeGreaterThan(0);
      terminal.look(2);
      expect(rowText(terminal, 0)).toBe("Hi \u4e2d\u6587 \u{1f468}\u200d\u{1f469}\u200d\u{1f467}");
      expect(rowText(terminal, 1)).toBe("L1");
      terminal.look(0);
      expect(rowText(terminal, 3)).toBe("L5");

      terminal.resize(10, 4, 80, 64);
      expect(terminal.frame()?.cols).toBe(10);

      terminal.write(encoder.encode(`${ESC}[6n`));
      const cpr = decoder.decode(terminal.replies());
      expect(cpr.startsWith(`${ESC}[`) && cpr.endsWith("R")).toBe(true);
    } finally {
      terminal.free();
    }
  });
});
