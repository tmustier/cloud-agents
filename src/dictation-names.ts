// agent-default (not a user rule): 2027-01-02 — how many of the owner's latest threads are searched for names.
export const THREADS_WITH_NAMES = 300;
// Whisper keeps the last 223 tokens of its prompt and drops what comes before:
// https://github.com/openai/whisper/blob/main/whisper/decoding.py
// agent-default (not a user rule): 2027-01-02 — names take about a token for three letters.
const MAX_PROMPT = 600;
// agent-default (not a user rule): 2027-01-02 — what the prompt holds, so that no name the owner adds is dropped.
export const MAX_OWN_NAMES = 400;

const SEPARATOR = /[\n,;]+/;
const PLAIN_WORD = /^\p{Ll}{4,}$/u;
const CAPITALISED = /^\p{Lu}[\p{L}\d'’.-]*$/u;
const CAPITAL_INSIDE = /^\p{L}+\p{Lu}|^\p{Lu}\p{L}*\d/u;

export const ownNames = (text: string): Array<string> => [
  ...new Set(
    text
      .split(SEPARATOR)
      .map((name) => name.replaceAll(/\s+/g, " ").trim())
      .filter((name) => name !== ""),
  ),
];

const wordsOf = (title: string): Array<string> =>
  title.split(/\s+/).map((word) => word.replaceAll(/^[^\p{L}\d]+|(['’]s)?[^\p{L}\d]*$/gu, ""));

/**
 * The names in titles such as “Byron Bay travel planning”: words with a capital where a sentence has none, together
 * when they follow each other, most frequent first. A title That Has Capitals Throughout says nothing about names.
 */
export function namesInTitles(titles: ReadonlyArray<string>): Array<string> {
  const written = titles.flatMap((title) => {
    const words = wordsOf(title);
    return words.slice(1).some((word) => PLAIN_WORD.test(word)) ? [words] : [];
  });
  const plain = new Set(written.flat().filter((word) => word === word.toLowerCase()));
  const isName = (word: string) =>
    word.length > 1 && CAPITALISED.test(word) && !plain.has(word.toLowerCase());
  const inside = new Set(written.flatMap((words) => words.slice(1).filter(isName)));
  const counts = new Map<string, number>();
  for (const words of written) {
    let run: Array<string> = [];
    for (const [index, word] of [...words, ""].entries()) {
      if (index === 0 ? inside.has(word) || CAPITAL_INSIDE.test(word) : isName(word)) {
        run.push(word);
      } else if (run.length > 0) {
        const name = run.join(" ");
        counts.set(name, (counts.get(name) ?? 0) + 1);
        run = [];
      }
    }
  }
  return [...counts].toSorted(([, a], [, b]) => b - a).map(([name]) => name);
}

/** What Whisper reads before the recording: it spells what it hears as it is written there. The owner's own come last. */
export function namesPrompt(
  own: ReadonlyArray<string>,
  projects: ReadonlyArray<string>,
  titles: ReadonlyArray<string>,
): string | undefined {
  const kept = new Map<string, string>();
  let length = 0;
  for (const name of [...own, ...projects, ...namesInTitles(titles)]) {
    const key = name.toLowerCase();
    if (!kept.has(key) && length + name.length + 2 <= MAX_PROMPT) {
      kept.set(key, name);
      length += name.length + 2;
    }
  }
  return kept.size === 0 ? undefined : `${[...kept.values()].toReversed().join(", ")}.`;
}
