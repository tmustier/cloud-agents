import type { EntryRecord } from "@earendil-works/pi-durable";
import { textOf } from "./outcome";
import { toTimelineEntry } from "./timeline-view";

type Entry = Pick<EntryRecord, "kind" | "model" | "data"> & { id: number };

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
  const message = latest?.message;
  // pi-durable’s generation task also settles a toolUse response with no calls as an answer.
  const answered =
    message !== undefined &&
    (message.stopReason === "stop" ||
      message.stopReason === "length" ||
      (message.stopReason === "toolUse" &&
        !message.content.some((part) => part.type === "toolCall")));
  const text = answered ? textOf(message) : "";
  return {
    answer: latest !== undefined && text !== "" ? { ...latest, text } : undefined,
    settledBy: latest?.entry,
    at: items.flatMap((entry) => entry.model ?? []).find((message) => "timestamp" in message)
      ?.timestamp,
    through: Number(items.find((entry) => toTimelineEntry(entry) !== undefined)?.id ?? 0),
  };
}
