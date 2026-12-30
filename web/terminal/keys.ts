/** What keys type into a terminal: https://invisible-island.net/xterm/ctlseqs/ctlseqs.html */
export type Arrow = "A" | "B" | "C" | "D";

export const arrowOf = (isApplication: boolean, final: Arrow): string =>
  `\u001B${isApplication ? "O" : "["}${final}`;

const ARROWS: ReadonlyMap<string, Arrow> = new Map([
  ["ArrowUp", "A"],
  ["ArrowDown", "B"],
  ["ArrowRight", "C"],
  ["ArrowLeft", "D"],
]);
const NAMED: ReadonlyMap<string, string> = new Map([
  ["Enter", "\r"],
  ["Escape", "\u001B"],
  ["Backspace", "\u007F"],
  ["Tab", "\t"],
  ["Delete", "\u001B[3~"],
  ["Home", "\u001B[H"],
  ["End", "\u001B[F"],
  ["PageUp", "\u001B[5~"],
  ["PageDown", "\u001B[6~"],
]);

/** A letter typed with Control, or the text as it is where that means nothing. */
export function withControl(text: string): string {
  const code = text.toUpperCase().charCodeAt(0);
  return text.length === 1 && code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : text;
}

type Pressed = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** What a key types, or undefined for one that is left to the browser. */
export function typed(event: Pressed, isApplication: boolean): string | undefined {
  const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (metaKey || (ctrlKey && shiftKey)) {
    return undefined;
  }
  const arrow = ARROWS.get(key);
  if (arrow !== undefined) {
    return arrowOf(isApplication, arrow);
  }
  if (key === "Tab" && shiftKey) {
    return "\u001B[Z";
  }
  const named = NAMED.get(key) ?? (key.length === 1 ? key : undefined);
  if (named === undefined) {
    return undefined;
  }
  return `${altKey ? "\u001B" : ""}${ctrlKey ? withControl(named) : named}`;
}

/**
 * Text as a paste. A program that asked for it is told where the paste begins and ends, and what is pasted must not
 * end it by itself and go on as if typed.
 */
export function pasted(text: string, isBracketed: boolean): string {
  const lines = text.replaceAll("\u001B", "").replaceAll(/\r?\n/g, "\r");
  return isBracketed ? `\u001B[200~${lines}\u001B[201~` : lines;
}

/** Turns of the wheel over the middle of the screen, for a program that follows the mouse. */
export function wheel(
  lines: number,
  { cols, rows }: { cols: number; rows: number },
  isSgr: boolean,
) {
  const button = lines > 0 ? 65 : 64;
  const [x, y] = [Math.ceil(cols / 2), Math.ceil(rows / 2)];
  const one = isSgr
    ? `\u001B[<${button};${x};${y}M`
    : `\u001B[M${String.fromCharCode(32 + button, 32 + Math.min(x, 95), 32 + Math.min(y, 95))}`;
  return one.repeat(Math.abs(lines));
}
