import { expect, it } from "vite-plus/test";
import { sinceAsked } from "../src/since-asked.ts";
import type { TimelineEntry, TimelinePart } from "../src/timeline.ts";
import { fc } from "./property.ts";

function transcript() {
  const entries: Array<TimelineEntry> = [];
  function append(role: TimelineEntry["role"], parts: Array<TimelinePart>, source?: string) {
    const id = 1 + entries.length * 3;
    entries.push({ id, role, parts, ...(source !== undefined && { source }) });
    return id;
  }
  const ask = (source: string) =>
    append(
      "user",
      [
        {
          type: "text",
          text:
            source === "agent"
              ? "[source=agent author=Scout requester=scout]\n\nReport?"
              : "Progress?",
        },
      ],
      source,
    );
  async function* backwards() {
    yield* entries.toReversed();
  }
  return { append, ask, backwards };
}

const run = fc.record({
  from: fc.constantFrom("user", "agent", "schedule", "webhook"),
  answer: fc.constantFrom("NO_REPLY", "one", "several", "sent back"),
});

it("Focus prefers the last answer to a person, however many text parts each answer has", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(run), fc.boolean(), async (runs, helper) => {
      const { append, ask, backwards } = transcript();
      let asked, person, fallback;
      for (const { from, answer } of runs) {
        const message = ask(from);
        if (from === "user" || (helper && from === "agent")) {
          asked = message;
          person = fallback = undefined;
        }
        const id = append(
          "assistant",
          answer === "several"
            ? [
                { type: "text", text: "Part one." },
                { type: "text", text: "Part two." },
              ]
            : [{ type: "text", text: answer }],
        );
        if (answer === "sent back") {
          ask("check");
        } else if (answer !== "NO_REPLY") {
          fallback = id;
          if (from !== "agent") {
            person = id;
          }
        }
      }
      const focus = await sinceAsked(backwards(), helper);
      expect(focus.asked?.id).toBe(asked);
      expect(focus.answer?.id).toBe(person ?? fallback);
    }),
  );
});
