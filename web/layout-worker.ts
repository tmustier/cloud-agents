import type { Options, Plugin } from "prettier";
import { respaced } from "./code-layout.ts";

export type LayoutAsk = {
  text: string;
  parser: "babel" | "babel-ts" | "css" | "scss" | "less";
  width: number;
};
export type LayoutAnswer = { shown: string | undefined };

type Prettier = { format: (text: string, options: Options) => Promise<string> };

const load = <File>(file: string) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `vite.config.ts` puts Prettier's own files there.
  import(/* @vite-ignore */ `${PRETTIER}${file}.mjs`) as Promise<File>;

async function laidOut({ text, parser, width }: LayoutAsk): Promise<string | undefined> {
  const files = parser.startsWith("babel") ? ["babel", "estree"] : ["postcss"];
  const [prettier, ...plugins] = await Promise.all([
    load<Prettier>("standalone"),
    ...files.map((file) => load<Plugin>(file)),
  ]);
  const formatted = await prettier.format(text, {
    parser,
    plugins,
    printWidth: width,
    quoteProps: "preserve",
    embeddedLanguageFormatting: "off",
  });
  return respaced(text, formatted);
}

const answer = (shown: string | undefined) => postMessage({ shown } satisfies LayoutAnswer);

addEventListener("message", ({ data }: MessageEvent<LayoutAsk>) => {
  // Prettier throws for a file with a mistake in it, which then shows as it is.
  laidOut(data).then(answer, () => answer(undefined));
});
