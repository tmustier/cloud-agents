import type { TimelineEntry } from "../src/timeline.ts";

type Reply = (text: string, kind: "progress" | "answer") => void;
export type VoiceTask = (text: string, reply: Reply, signal: AbortSignal) => Promise<void>;

export type VoiceReplyPhase = "idle" | "waiting" | "active";

/** Follows committed agent speech for this call's messages, including steers answered together. */
export class VoiceReplies {
  #pending = new Map<string, Reply>();
  #active: { key: string; reply: Reply } | undefined;
  #through = 0;
  #call: AbortSignal | undefined;

  get phase(): VoiceReplyPhase {
    if (this.#active !== undefined) {
      return "active";
    }
    return this.#pending.size > 0 ? "waiting" : "idle";
  }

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
      if (this.#active?.key === key && this.#active.reply === reply) {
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
        if (entry.source === "withdrawn") {
          if (key !== undefined) {
            this.#pending.delete(key);
            if (this.#active?.key === key) {
              this.#active = undefined;
            }
          }
          continue;
        }
        if (key !== undefined) {
          const watched = this.#pending.get(key);
          if (watched !== undefined) {
            this.#pending.delete(key);
            this.#active = { key, reply: watched };
          }
        }
      } else if (entry.role === "assistant" && this.#active && entry.error === undefined) {
        const text = entry.parts
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n")
          .trim();
        const progress = entry.parts.some((part) => part.type === "tool_call");
        if (text && text !== "NO_REPLY") {
          this.#active.reply(text, progress ? "progress" : "answer");
        }
        if (!progress) {
          this.#active = undefined;
        }
      }
    }
  }
}
