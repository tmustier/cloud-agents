import type { TimelineEntry } from "../src/timeline.ts";

type Reply = (text: string, kind: "progress" | "answer") => void;
export type VoiceTask = (text: string, reply: Reply, signal: AbortSignal) => Promise<void>;

/** Follows committed agent speech for this call's messages, including steers answered together. */
export class VoiceReplies {
  #pending = new Map<string, Reply>();
  #active: Reply | undefined;
  #through = 0;
  #call: AbortSignal | undefined;

  watch(key: string, reply: Reply, signal: AbortSignal) {
    if (this.#call !== signal) {
      this.#call = signal;
      signal.addEventListener(
        "abort",
        () => {
          if (this.#call === signal) {
            this.#pending.clear();
            this.#active = undefined;
            this.#call = undefined;
          }
        },
        { once: true },
      );
    }
    this.#pending.set(key, reply);
    return () => {
      this.#pending.delete(key);
      if (this.#active === reply) {
        this.#active = undefined;
      }
    };
  }

  read(entries: ReadonlyArray<TimelineEntry>) {
    if (!this.#active && !this.#pending.size) {
      return;
    }
    for (const entry of entries) {
      if (entry.id <= this.#through) {
        continue;
      }
      this.#through = entry.id;
      if (entry.role === "user") {
        if (entry.source === "agent" || entry.source === "child_result") {
          continue;
        }
        const key = entry.messageId;
        this.#active =
          key === undefined || entry.source === "withdrawn" ? undefined : this.#pending.get(key);
        if (key) {
          this.#pending.delete(key);
        }
      } else if (entry.role === "assistant" && this.#active && entry.error === undefined) {
        const text = entry.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n")
          .trim();
        const progress = entry.parts.some((part) => part.type === "tool_call");
        if (text && text !== "NO_REPLY") {
          this.#active(text, progress ? "progress" : "answer");
        }
        if (!progress) {
          this.#active = undefined;
        }
      }
    }
  }
}
