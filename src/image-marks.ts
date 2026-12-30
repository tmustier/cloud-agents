/** What stands in a message's text where its `number`th picture is, so that the agent knows which one is meant there. */
export const imageMark = (number: number): string => `[Image ${number}]`;

/** What stands there for a file that is no picture. */
export const fileMark = (name: string): string => `[${name}]`;

const MARK = String.raw`\[(?:Image \d+|(?:[^[\]\n/]|\[[^[\]\n/]*\])+\.\w+)\](?!\()`;
const LEADING = new RegExp(String.raw`^(?:\s*${MARK})+\s*`);
const MARKS = new RegExp(MARK, "g");
const FILM = /\.(?:mp4|mov|m4v|webm)$/i;

function wordFor(mark: string): string {
  const name = mark.slice(1, -1);
  return /^Image \d+$/.test(name) ? "image" : FILM.test(name) ? "recording" : name;
}

/** `task` without the marks of files before its first words: empty when it is only files. */
export const withoutLeadingMarks = (task: string): string => task.replace(LEADING, "");

/** `task` as a name: its words, with a plain one for each file that stands between or after them. */
export function withoutMarks(task: string): string {
  const words = withoutLeadingMarks(task).replaceAll(MARKS, wordFor);
  const [mark] = task.match(MARKS) ?? [];
  if (words !== "" || mark === undefined) {
    return words;
  }
  const word = wordFor(mark);
  return word === mark.slice(1, -1) ? word : word.charAt(0).toUpperCase() + word.slice(1);
}
