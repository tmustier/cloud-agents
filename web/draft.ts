import type { ComposerValue } from "@earendil-works/elanor-react";
import type { TimelineFile } from "../src/timeline.ts";

/**
 * A chip in a message: an attached file, on its way until it has `file`, an answer quoted whole, a file the agent has, or
 * a comment on a line it changed.
 */
export type MessageChip =
  | { kind: "file"; id: string; label: string; file?: TimelineFile }
  | { kind: "quote"; id: string; label: string; text: string }
  | { kind: "path"; id: string; label: string; path: string }
  | { kind: "comment"; id: string; label: string; on: string; code: string; text: string };

export type Message = ComposerValue<MessageChip>;

export type Written = { text: string; files: Array<string> };

/** What is sent: the words with quotes as Markdown, and the ids of the files. */
export function toSend(message: Message): Written {
  const files: Array<string> = [];
  const text = message
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (part.kind === "quote") {
        return `\n\n${part.text.replaceAll(/^/gm, "> ")}\n\n`;
      }
      if (part.kind === "path") {
        return `\`${part.path}\``;
      }
      if (part.kind === "comment") {
        return `\n\nOn ${part.on}:\n> ${part.code}\n\n${part.text}\n\n`;
      }
      if (part.file !== undefined) {
        files.push(part.file.id);
      }
      return part.label;
    })
    .join("")
    .replaceAll(/[ \u00a0]*\n{2,}[ \u00a0]*/g, "\n\n")
    .trim();
  return { text, files };
}

export const uploading = (message: Message): boolean =>
  message.some(
    (part) => typeof part !== "string" && part.kind === "file" && part.file === undefined,
  );

/** Kept on this device until it is sent, without files still on their way. */
export function storeDraft(key: string, message: Message): void {
  const kept = message.filter(
    (part) => typeof part === "string" || part.kind !== "file" || part.file !== undefined,
  );
  if (kept.length === 0) {
    localStorage.removeItem(`draft/${key}`);
  } else {
    localStorage.setItem(`draft/${key}`, JSON.stringify(kept));
  }
}

export function storedDraft(key: string): Message {
  const stored = localStorage.getItem(`draft/${key}`);
  if (stored === null) {
    return [];
  }
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `storeDraft` writes this key.
    return JSON.parse(stored) as Message;
  } catch {
    return [stored];
  }
}
