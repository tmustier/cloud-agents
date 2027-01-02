export type Answered = { question: string; answer: string };

export const savedAs = (name: string): string => `Saved as ${name}`;

export const isSavedSecret = (answer: string): boolean =>
  /^Saved as [A-Za-z_][A-Za-z0-9_]*$/.test(answer);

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
