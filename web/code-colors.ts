import theme from "@earendil-works/elanor-code-themes/highlights";
import { init, isSupportedLanguage } from "@pierre/highlights/core";
import type { Highlighter, Lang } from "@pierre/highlights/core";
import wasm from "@pierre/highlights/highlights.wasm?url";
import { extensionOf } from "./file-text.ts";

export type Run = { text: string; color: string | undefined };

// agent-default (not a user rule): 2027-01-02 — as in Elanor's own code blocks: longer lines stay plain.
const MOST_COLORED = 1000;
const PLAIN = new Set(["", "-punctuation"].map((role) => `var(--semantic-color-text-code${role})`));

let highlighter: Highlighter | undefined;

export async function start(): Promise<void> {
  const response = await fetch(wasm);
  if (!response.ok) {
    throw new Error(`highlights.wasm HTTP ${response.status}`);
  }
  highlighter = init(await WebAssembly.compile(await response.arrayBuffer()));
}

function languageOf(name: string): Lang | undefined {
  const file = name.split("/").at(-1)?.toLowerCase() ?? "";
  return [extensionOf(file), file].find((one) => isSupportedLanguage(one));
}

/** The words of each line in the color of what they are in the language of the file. */
export function colored(name: string, text: string): Array<Array<Run>> | undefined {
  const lang = languageOf(name);
  if (highlighter === undefined || lang === undefined) {
    return undefined;
  }
  const { tokens } = highlighter.codeToTokens(text, {
    lang,
    theme,
    tokenizeMaxLineLength: MOST_COLORED,
  });
  return tokens.map((line) => {
    const runs: Array<Run> = [];
    for (const { content, color } of line) {
      const own = color === undefined || PLAIN.has(color) ? undefined : color;
      const last = runs.at(-1);
      if (last !== undefined && (last.color === own || content.trim() === "")) {
        last.text += content;
      } else {
        runs.push({ text: content, color: own });
      }
    }
    return runs;
  });
}
