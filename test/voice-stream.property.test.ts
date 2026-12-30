import { expect, it } from "vite-plus/test";
import { IDLE } from "../src/timeline.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { defaultVoicePrefs } from "../web/voice/prefs.ts";
import { SpeechSession } from "../web/voice/speech-session.ts";
import { SpeechChunker } from "../web/voice/speech-text.ts";
import { fc } from "./property.ts";

const reply = fc.record({
  word: fc.constantFrom("One", "Deux", "Three 👋", "四"),
  end: fc.constantFrom("done", "done", "failed", "silent"),
  showPartial: fc.boolean(),
  showCommit: fc.boolean(),
});

it("speaks replies once, in order, even when the next partial arrives with an earlier commit", async () => {
  await fc.assert(
    fc.property(fc.array(reply, { minLength: 1 }), (replies) => {
      let spoken = "";
      const session = new SpeechSession(
        defaultVoicePrefs(),
        {
          roomUrl: () => "",
          setVoiceMode: async () => {},
          send: async () => {},
          stopAgent: async () => {},
          onLevel: () => {},
          onState: ({ captions }) => {
            spoken = captions.assistant;
          },
        },
        1,
      );
      const entries: Array<TimelineEntry> = [
        { id: 1, role: "assistant", parts: [{ type: "text", text: "Before the call" }] },
      ];
      const expected: Array<string> = [];
      for (const [index, { word, end, showPartial, showCommit }] of replies.entries()) {
        const first = `${word} ${index}!`;
        const answer = end === "silent" ? "NO_REPLY" : `${first} More words.`;
        const id = entries.length + 1;
        if (showPartial && end !== "silent") {
          session.updateTimeline(entries, {
            ...IDLE,
            busy: true,
            partial: [{ type: "text", text: `${first} Mo` }],
          });
          if (end === "failed") {
            expected.push(first);
          }
        }
        entries.push({
          id,
          role: "assistant",
          parts: [
            { type: "thinking", text: "Private" },
            { type: "text", text: answer },
          ],
          ...(end === "failed" && { error: "Interrupted" }),
        });
        if (end === "done") {
          expected.push(answer);
        }
        if (showCommit) {
          session.updateTimeline(entries, { ...IDLE, busy: true });
        }
      }
      session.updateTimeline(entries, IDLE);
      session.updateTimeline(entries, IDLE);
      expect(spoken).toBe(expected.join(" "));
      session.stop();
    }),
  );
});

it("leaves every part of tables and fenced code out of speech however the text arrives", async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom("```", "~~~", "````"),
      fc.constantFrom("", "```", "~~~", "```json"),
      fc.constantFrom("", "!", ".", "?"),
      fc.array(fc.nat(100)),
      (fence, inside, punctuation, cuts) => {
        const body = inside === fence ? "" : inside;
        const markdown = `Start here.\n${fence}ts\n${body}\nSkip this.\n${fence}\n| first${punctuation} second | third |\nFinish here.`;
        const reader = new SpeechChunker();
        const spoken = cuts
          .toSorted((a, b) => a - b)
          .flatMap((end) => reader.push(markdown.slice(0, end)));
        expect([...spoken, ...reader.push(markdown, true)]).toEqual([
          "Start here.",
          "Finish here.",
        ]);
      },
    ),
  );
});
