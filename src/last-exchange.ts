import type { EntryRecord } from "@earendil-works/pi-durable";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { textOf } from "./outcome.ts";
import { isJsonObject } from "./parse.ts";
import { head, tail } from "./clip.ts";

// agent-default (not a user rule): 2026-12-30 — how far back it goes: messages of the owner, entries, and characters of each text but the answer.
const MOST_ASKED = 3;
const MOST_ENTRIES = 400;
const MAX_TEXT = 2000;

const CHECKER = /^\[source=check author=([^\]\n]*) requester=[^\]\n]*\]\n/;

export type Entry = Pick<EntryRecord, "kind" | "data" | "model">;

/** Older chats hold notes from a second reader, which sent an agent back to its answer; Pi kept them as a user's message without data. */
export function checkerOf({ kind, model }: Entry): { source: "check"; author: string } | undefined {
  const message = kind === "pi.user" ? model?.[0] : undefined;
  const author = message === undefined ? undefined : CHECKER.exec(wordsOf(message))?.[1];
  return author === undefined ? undefined : { source: "check", author };
}

function wordsOf({ content }: Message): string {
  return typeof content === "string"
    ? content
    : content.flatMap((one) => (one.type === "text" ? [one.text] : [])).join("\n");
}

const clip = (text: string) =>
  text.length <= MAX_TEXT
    ? text
    : `${head(text, MAX_TEXT / 2)}\n[… cut …]\n${tail(text, MAX_TEXT / 2)}`;

/** Keeps what a conversation says from closing the tag it stands in. */
const quoted = (text: string) => text.replaceAll("<", "&lt;");

export const part = (name: string, text: string) => `<${name}>\n${quoted(text)}\n</${name}>`;

const SHOWS: ReadonlySet<string> = new Set(["send_file", "ui"]);

function shownIn(message: AssistantMessage): Array<string> {
  return message.content.flatMap((call) => {
    if (call.type !== "toolCall" || !SHOWS.has(call.name)) {
      return [];
    }
    const { note, name, path, kind } = call.arguments;
    const words = [note, name, path, kind].find((one) => typeof one === "string" && one !== "");
    return [typeof words === "string" ? words : call.name];
  });
}

export type Exchange = {
  /** The last few messages before the one the agent was woken with, oldest first. */
  before: Array<string>;
  woken: string;
  answer: string;
  /** What the agent sent beside its answer. */
  shown: Array<string>;
};

/** The end of a conversation, from its newest entry back; undefined when that is no answer. */
export async function lastExchange(
  newestFirst: AsyncIterable<Entry>,
): Promise<Exchange | undefined> {
  const before: Array<string> = [];
  const shown: Array<string> = [];
  let answer: string | undefined;
  let woken: string | undefined;
  let people = 0;
  let seen = 0;
  for await (const entry of newestFirst) {
    const { kind, data, model } = entry;
    const checker = checkerOf(entry);
    const source = checker?.source ?? (isJsonObject(data) ? data["source"] : undefined);
    const isPerson =
      kind === "cloud.message"
        ? source === "user"
        : checker === undefined && kind !== "pi.compaction";
    seen++;
    for (const message of (model ?? []).toReversed()) {
      if (message.role === "assistant") {
        if (woken === undefined) {
          shown.unshift(...shownIn(message));
        }
        if (message.content.some(({ type }) => type === "toolCall")) {
          continue;
        }
        const text = textOf(message);
        if (answer === undefined) {
          answer = text;
        } else if (text !== "") {
          before.unshift(`Agent:\n${clip(text)}`);
        }
      } else if (message.role === "user") {
        const said = `${isPerson ? "Owner" : `Woken by ${typeof source === "string" ? source : "a summary"}`}:\n${clip(wordsOf(message))}`;
        if (woken === undefined) {
          woken = said;
        } else {
          before.unshift(said);
        }
        people += Number(isPerson);
      }
    }
    if (answer === undefined || people >= MOST_ASKED || seen >= MOST_ENTRIES) {
      break;
    }
  }
  return answer === undefined || answer === "" || woken === undefined
    ? undefined
    : { before, woken, answer, shown };
}
