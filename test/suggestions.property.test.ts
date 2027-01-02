import { expect, it } from "vite-plus/test";
import { toSend } from "../web/draft.ts";
import type { Message } from "../web/draft.ts";
import { hasSuggestion, toggleSuggestion } from "../web/suggestions.ts";
import { fc } from "./property.ts";

const SUGGESTIONS = ["why did it fail?", "fix the second one too", "show me"];
const chip = { kind: "path" as const, id: "p", label: "a.ts", path: "a.ts" };
const written: fc.Arbitrary<Message> = fc.constantFrom<Message>(
  [],
  ["Thanks."],
  ["Thanks.\n\nAnd one more\n"],
  [chip],
  ["See ", chip, " first"],
);

it("has each suggestion pressed an odd number of times, in any order, and keeps what was written", async () => {
  await fc.assert(
    fc.property(written, fc.array(fc.constantFrom(...SUGGESTIONS)), (before, presses) => {
      let message = before;
      const taken = new Set<string>();
      for (const press of presses) {
        message = toggleSuggestion(message, press);
        if (!taken.delete(press)) {
          taken.add(press);
        }
        for (const one of SUGGESTIONS) {
          expect(hasSuggestion(message, one)).toBe(taken.has(one));
        }
      }
      const said = toSend(message).text;
      const own = toSend(before).text;
      expect(said).toBe(
        presses.length === 0 ? own : [own, ...taken].filter((part) => part !== "").join("\n"),
      );
    }),
  );
});
