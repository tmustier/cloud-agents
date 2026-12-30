export type Answered = { question: string; answer: string };

/** The answer to a question for a secret. */
export const savedAs = (name: string): string => `Saved as ${name}`;

/** Whether an answer only names a secret, whose value is changed in the settings. */
export const isSavedSecret = (answer: string): boolean =>
  /^Saved as [A-Za-z_][A-Za-z0-9_]*$/.test(answer);

type Parts = { answered: Array<Answered>; rest: string };

/** The questions of an agent's that a message answers, as the Worker's `settle` writes them, and the rest of it. */
export function answeredIn(text: string): Parts {
  const answered: Array<Answered> = [];
  const rest: Array<string> = [];
  for (const block of text.split("\n\n")) {
    const [question = "", answer, ...more] = block.split("\n");
    if (answer?.startsWith("→ ") === true && question !== "") {
      answered.push({ question, answer: [answer.slice(2), ...more].join("\n") });
    } else {
      rest.push(block);
    }
  }
  return { answered, rest: rest.join("\n\n") };
}
