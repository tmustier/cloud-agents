import { defineTool, section } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { defineFeature } from "../../src/features/feature.ts";
import type { JsonValue } from "../../src/parse.ts";

/**
 * A feature from outside cloud-agents, as a deployment adds its own: an agent keeps notes for itself, and reads them
 * at the top of every request, so that what it learnt outlives a compaction. It uses Pi Durable and the feature's
 * host, nothing else of the Worker.
 */
const linesOf = (kept: JsonValue | undefined): Array<string> =>
  Array.isArray(kept) ? kept.filter((line) => typeof line === "string") : [];

export const notes = defineFeature({
  name: "notes",
  adds: ({ kept }) => ({
    tools: [
      defineTool({
        name: "note_keep",
        description:
          "Keep one line for yourself. Your notes head every later request, also after earlier messages were summarised.",
        parameters: obj({ text: str({ minLength: 1, maxLength: 400 }) }),
        replay: "safe",
        execute: async ({ text }) => {
          const all = [...linesOf(kept.get("lines")), text.trim()];
          kept.put("lines", all);
          return { output: [{ type: "text", text: `Kept. You have ${all.length} notes.` }] };
        },
      }),
    ],
    sections: [
      section("notes", () => {
        const lines = linesOf(kept.get("lines"));
        return lines.length === 0 ? undefined : lines.map((line) => `- ${line}`).join("\n");
      }),
    ],
  }),
});
