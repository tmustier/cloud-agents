/** What stands in a message's text where its `number`th picture is, so that the agent knows which one is meant there. */
export const imageMark = (number: number): string => `[Image ${number}]`;

/** What stands there for a file that is no picture. */
export const fileMark = (name: string): string => `[${name}]`;

/** `task` as a name: its words, with a plain one for each picture that stands between or after them. */
export function withoutImageMarks(task: string): string {
  const words = task.replace(/^(?:\s*\[Image \d+\])+\s*/, "").replaceAll(/\[Image \d+\]/g, "image");
  return words === "" && task !== "" ? "Image" : words;
}
