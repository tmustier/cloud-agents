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

const flat = (messages: ReadonlyArray<Message>): Message =>
  messages.flatMap((message, index) => (index === 0 ? message : ["\n\n", ...message]));

/** `written` before what the box holds `now`. */
export const before = (written: Message, now: Message): Message =>
  now.length === 0 ? written : flat([written, now]);

function store(name: string, message: Message): void {
  if (message.length === 0) {
    localStorage.removeItem(name);
  } else {
    localStorage.setItem(name, JSON.stringify(message));
  }
}

function stored(name: string): Message {
  const kept = localStorage.getItem(name);
  if (kept === null) {
    return [];
  }
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `store` writes these keys.
    return JSON.parse(kept) as Message;
  } catch {
    return [kept];
  }
}

const leaving = new Map<string, ReadonlyArray<Message>>();

/** Kept on this device until it is sent, without files still on their way. It then holds what `storedDraft` took in. */
export function storeDraft(key: string, message: Message): void {
  if ((leaving.get(key) ?? []).length === 0) {
    localStorage.removeItem(`leaving/${key}`);
  }
  store(
    `draft/${key}`,
    message.filter(
      (part) => typeof part === "string" || part.kind !== "file" || part.file !== undefined,
    ),
  );
}

/** Forgets the draft of a message that was sent. Its box can't always: the page may have left it for where the message led. */
export const dropDraft = (key: string): void => storeDraft(key, []);

/**
 * Keeps `message` on this device while it is on its way, apart from the draft, so that it is neither lost with the
 * page nor back in the box of one that only left the chat. Call what it returns when the send has ended.
 */
export function keepWhileSent(key: string, message: Message): () => void {
  const keep = (all: ReadonlyArray<Message>) => {
    leaving.set(key, all);
    store(`leaving/${key}`, flat(all));
  };
  keep([...(leaving.get(key) ?? []), message]);
  return () => keep((leaving.get(key) ?? []).filter((one) => one !== message));
}

/** The draft, after anything that a page which is gone was still sending. */
export function storedDraft(key: string): Message {
  const draft = stored(`draft/${key}`);
  if ((leaving.get(key) ?? []).length > 0) {
    return draft;
  }
  const stranded = stored(`leaving/${key}`);
  return stranded.length === 0 ? draft : before(stranded, draft);
}
