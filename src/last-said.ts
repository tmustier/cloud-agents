import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { isQuiet, textOf } from "./outcome";
import type { Ended } from "./outcome";
import { isJsonObject } from "./parse";
import { toTimelineEntry } from "./timeline-view";

type Entry = Pick<EntryRecord, "kind" | "model" | "data"> & { id: number };

function answeredText(message: AssistantMessage): string {
  // pi-durable’s generation task also settles a toolUse response with no calls as an answer.
  const answered =
    message.stopReason === "stop" ||
    message.stopReason === "length" ||
    (message.stopReason === "toolUse" && !message.content.some((part) => part.type === "toolCall"));
  return answered ? textOf(message) : "";
}

function userText(message: Extract<Message, { role: "user" }>): string {
  return typeof message.content === "string"
    ? message.content.trim()
    : message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
}

function latestAssistant(items: ReadonlyArray<Entry>) {
  for (const item of items) {
    const message = item.model?.findLast(({ role }) => role === "user" || role === "assistant");
    if (message?.role === "user") {
      return undefined;
    }
    if (message?.role === "assistant") {
      return { entry: item.id, message };
    }
  }
  return undefined;
}

/** Entries are newest first. Even an empty answer can settle an input. */
export function lastSaid(items: ReadonlyArray<Entry>) {
  const latest = latestAssistant(items);
  const text = latest === undefined ? "" : answeredText(latest.message);
  const earlier =
    latest !== undefined && isQuiet(text) ? previousAnswer(items, latest.entry) : undefined;
  const asked = items.find(({ data }) => isJsonObject(data) && data["source"] === "user")?.id ?? 0;
  return {
    /** The one before a quiet answer, and whether it came after all that a person wrote. */
    earlier: earlier && { entry: earlier.entry, followsPerson: earlier.entry > asked },
    answer: latest !== undefined && text !== "" ? { ...latest, text } : undefined,
    settledBy: latest?.entry,
    at: items.flatMap((entry) => entry.model ?? []).find((message) => "timestamp" in message)
      ?.timestamp,
    through: Number(items.find((entry) => toTimelineEntry(entry) !== undefined)?.id ?? 0),
  };
}

/** Entries are newest first. Whether the run's last step before `beforeEntry` failed, so that its end left something undone. */
export function endedOnFailedStep(items: ReadonlyArray<Entry>, beforeEntry: number): boolean {
  for (const item of items) {
    const message = item.id < beforeEntry ? item.model?.at(-1) : undefined;
    if (message?.role === "toolResult") {
      return message.isError;
    }
    if (message?.role === "user") {
      return false;
    }
  }
  return false;
}

/** Whether the run of a quiet last answer gave another before it, as when news was queued while the agent wrote that one. */
export function saidInRun(
  { earlier }: Pick<ReturnType<typeof lastSaid>, "earlier">,
  run: { readonly byOwner: boolean },
  before: Pick<Ended, "through"> | undefined,
): boolean {
  return (
    earlier !== undefined &&
    (before === undefined ? run.byOwner && earlier.followsPerson : earlier.entry > before.through)
  );
}

/** Entries are newest first. The last non-quiet answer strictly before `beforeEntry`, with the message it answered. */
export function previousAnswer(items: ReadonlyArray<Entry>, beforeEntry: number) {
  let found: { entry: number; message: AssistantMessage; text: string } | undefined;
  for (const item of items) {
    if (item.id >= beforeEntry) {
      continue;
    }
    if (found === undefined) {
      const message = item.model?.findLast(({ role }) => role === "assistant");
      if (message?.role === "assistant") {
        const text = answeredText(message);
        if (text !== "" && (message.stopReason === "length" || !isQuiet(text))) {
          found = { entry: item.id, message, text };
        }
      }
      continue;
    }
    const user = item.model?.findLast(({ role }) => role === "user");
    if (user?.role === "user") {
      const asked = userText(user);
      return { ...found, ...(asked !== "" && { asked }) };
    }
  }
  return found === undefined ? undefined : { ...found, asked: undefined };
}
