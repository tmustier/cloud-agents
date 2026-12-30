import { expect, it } from "vite-plus/test";
import { formatShown } from "../src/asks.ts";
import { formatSentBefore, formatSentFile } from "../src/protocol.ts";
import { briefOf } from "../web/since-asked.ts";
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

const sends = fc.array(
  fc.constantFrom("picture", "text", "question", "change", "failed", "schema"),
  { maxLength: 5 },
);

it("Focus keeps the last run that delivered something and the last visible work before the question", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(sends), async (runs) => {
      const { append, ask, backwards } = transcript();
      ask("user");
      let serial = 0;
      let last: Array<string> = [];
      let shown: Array<string> = [];
      let changes: Array<string> = [];
      for (const [index, run] of runs.entries()) {
        if (index > 0) {
          ask("webhook");
        }
        const files: Array<string> = [];
        const pictures: Array<string> = [];
        const pairs: Array<string> = [];
        for (const kind of run) {
          const id = `item-${++serial}`;
          const file = {
            id,
            name: id,
            size: 9,
            contentType: kind === "text" ? "text/plain" : "image/png",
          };
          let name = "send_file";
          let text = formatSentFile(file);
          if (kind === "question") {
            name = "ask_owner";
            text = formatShown([
              { id, question: `Show ${id}?`, shows: file, options: [], at: 1 },
            ]).join("\n");
            pictures.push(id);
          } else if (kind === "change") {
            text += `\n${formatSentBefore("Redrawn", { ...file, id: `before-${id}` })}`;
            pairs.push(id);
          } else if (kind === "failed") {
            text = "File missing";
          } else if (kind === "schema") {
            name = "ui";
            text = "Schema";
          } else {
            files.push(id);
          }
          append("assistant", [{ type: "tool_call", name, callId: id, arguments: {} }]);
          append("tool", [
            { type: "tool_result", name, callId: id, text, isError: kind === "failed" },
          ]);
        }
        if (files.length + pictures.length + pairs.length > 0) {
          last = [...files, ...pictures];
          changes = pairs;
        }
        if (run.some((kind) => kind === "picture" || kind === "question" || kind === "change")) {
          shown = [...last, ...changes];
        }
        append("assistant", [{ type: "text", text: "Done" }]);
      }
      const { made } = briefOf(await sinceAsked(backwards(), false));
      expect(made?.files.map((file) => file.id) ?? []).toEqual(last);
      expect(made?.changes.map((pair) => pair.after.id) ?? []).toEqual(changes);
      ask("user");
      const { before } = briefOf(await sinceAsked(backwards(), false));
      expect([
        ...(before?.files.map((file) => file.id) ?? []),
        ...(before?.changes.map((pair) => pair.after.id) ?? []),
      ]).toEqual(shown);
    }),
  );
});
