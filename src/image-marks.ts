export const imageMark = (number: number): string => `[Image ${number}]`;

export const fileMark = (name: string): string => `[${name}]`;

const MARK = String.raw`\[(?:Image \d+|(?:[^[\]\n/]|\[[^[\]\n/]*\])+\.\w+)\](?!\()`;
const LEADING = new RegExp(String.raw`^(?:\s*${MARK})+\s*`);
const MARKS = new RegExp(MARK, "g");
const FILM = /\.(?:mp4|mov|m4v|webm)$/i;

function wordFor(mark: string): string {
  const name = mark.slice(1, -1);
  return /^Image \d+$/.test(name) ? "image" : FILM.test(name) ? "recording" : name;
}

export const withoutLeadingMarks = (task: string): string => task.replace(LEADING, "");

export function withoutMarks(task: string): string {
  const words = withoutLeadingMarks(task).replaceAll(MARKS, wordFor);
  const [mark] = task.match(MARKS) ?? [];
  if (words !== "" || mark === undefined) {
    return words;
  }
  const word = wordFor(mark);
  return word === mark.slice(1, -1) ? word : word.charAt(0).toUpperCase() + word.slice(1);
}
