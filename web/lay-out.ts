import { extensionOf } from "./file-text.ts";
import type { LayoutAnswer, LayoutAsk } from "./layout-worker.ts";

const PARSERS: ReadonlyMap<string, LayoutAsk["parser"]> = new Map([
  ["js", "babel"],
  ["mjs", "babel"],
  ["cjs", "babel"],
  ["jsx", "babel"],
  ["ts", "babel-ts"],
  ["mts", "babel-ts"],
  ["cts", "babel-ts"],
  ["tsx", "babel-ts"],
  ["css", "css"],
  ["scss", "scss"],
  ["less", "less"],
]);

// agent-default (not a user rule): 2027-01-02 — code with a longer line than this is laid out anew; what people and formatters write mostly stays below.
const LONG_LINE = 120;
// agent-default (not a user rule): 2027-01-02 — how many letters the new lines hold: what fits on a phone, but no fewer than lets code be, nor more than reads well.
const NARROWEST = 40;
const WIDEST = 80;
// What a line leaves for its number and at its end: `.file-text > [data-line]` in page.css.
const BESIDE_PX = 64;

function lettersAcross(): number {
  const style = getComputedStyle(document.documentElement);
  const pen = document.createElement("canvas").getContext("2d");
  if (pen === null) {
    return WIDEST;
  }
  pen.font = `${style.getPropertyValue("--text-label")} ${style.getPropertyValue("--mono")}`;
  const across = Math.floor((innerWidth - BESIDE_PX) / pen.measureText("0").width);
  return Math.min(Math.max(across, NARROWEST), WIDEST);
}

/** Code whose lines are too long to read, with its statements on lines of their own. */
export async function layOut(
  name: string,
  text: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const parser = PARSERS.get(extensionOf(name));
  if (
    parser === undefined ||
    typeof Worker === "undefined" ||
    !text.split("\n").some((line) => line.length > LONG_LINE)
  ) {
    return undefined;
  }
  const worker = new Worker(new URL("layout-worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
      worker.addEventListener("error", () => resolve(undefined), { once: true });
      worker.addEventListener("message", ({ data }: MessageEvent<LayoutAnswer>) =>
        resolve(data.shown),
      );
      worker.postMessage({ text, parser, width: lettersAcross() } satisfies LayoutAsk);
    });
  } finally {
    worker.terminate();
  }
}
