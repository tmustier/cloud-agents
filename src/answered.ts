export type Answered = { question: string; answer: string };

export const savedAs = (name: string): string => `Saved as ${name}`;

export const isSavedSecret = (answer: string): boolean =>
  /^Saved as [A-Za-z_][A-Za-z0-9_]*$/.test(answer);

export const BETWEEN_CHOSEN = "; ";

/** What was chosen of a question's options, with what the owner added in their own words. */
export function saidOf(chosen: ReadonlyArray<string>, more = ""): string {
  const words = more.trim();
  return chosen.length === 0
    ? words
    : [...chosen, ...(words === "" ? [] : [`also: ${words}`])].join(BETWEEN_CHOSEN);
}

export const picksOf = ({
  pick,
  picks = pick === undefined ? [] : [pick],
}: {
  readonly pick?: string | undefined;
  readonly picks?: ReadonlyArray<string> | undefined;
}): ReadonlyArray<string> => picks;

type Parts = { answered: Array<Answered>; rest: string };

export function answeredIn(text: string): Parts {
  const answered: Array<Answered> = [];
  const rest: Array<string> = [];
  for (const block of text.split("\n\n")) {
    const split = block.indexOf("\n→ ");
    const question = block.slice(0, split);
    if (split > 0 && !/\n(?!│ )/.test(question)) {
      const answer = block.slice(split + 3);
      answered.push({
        question: question.replaceAll("\n│ ", "\n"),
        answer: answer.replaceAll(/\n│ (?=\n|│ )/g, "\n"),
      });
    } else {
      rest.push(block);
    }
  }
  return { answered, rest: rest.join("\n\n") };
}
