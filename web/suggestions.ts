import type { Message } from "./draft.ts";

const isSame = (line: string, suggestion: string): boolean => line.trim() === suggestion;

export const hasSuggestion = (message: Message, suggestion: string): boolean =>
  message.some(
    (part) => typeof part === "string" && part.split("\n").some((line) => isSame(line, suggestion)),
  );

/** The message with a suggestion on a line of its own after what is written, or without it if it has it. */
export function toggleSuggestion(message: Message, suggestion: string): Message {
  if (hasSuggestion(message, suggestion)) {
    return message.flatMap((part): Message => {
      if (typeof part !== "string") {
        return [part];
      }
      const lines = part.split("\n");
      const rest = lines.filter((line) => !isSame(line, suggestion));
      return rest.length === lines.length
        ? [part]
        : rest.join("\n") === ""
          ? []
          : [rest.join("\n")];
    });
  }
  const last = message.at(-1);
  if (typeof last !== "string") {
    return [...message, last === undefined ? suggestion : `\n${suggestion}`];
  }
  const written = last.trimEnd();
  return [...message.slice(0, -1), written === "" ? suggestion : `${written}\n${suggestion}`];
}
