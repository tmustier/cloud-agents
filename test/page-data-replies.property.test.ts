import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Reply } from "../web/replies-kept.ts";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

afterEach(() => vi.unstubAllGlobals());

const edit = fc.record({
  other: fc.boolean(),
  question: fc.constantFrom("rain", "snow", "__proto__", "constructor"),
  action: fc.constantFrom("pick", "write", "look", "visit", "close"),
  words: fc.string({ unit: "grapheme", maxLength: 6 }),
  own: fc.boolean(),
});

it("preserves other questions when two tabs edit, skip and close questions before hearing about each other", async () => {
  const device = storage();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", storage());
  const left = await import("../web/replies-kept.ts");
  vi.resetModules();
  const right = await import("../web/replies-kept.ts");
  let run = 0;
  await fc.assert(
    fc.property(fc.array(edit, { minLength: 1, maxLength: 25 }), (edits) => {
      device.clear();
      const agent = `weather-${++run}`;
      const picked = new Map<string, Reply>();
      const looks = new Map<string, number>();
      const words = new Map<string, string>();
      let at: string | undefined;
      expect(left.repliesTo(agent)).toEqual(right.repliesTo(agent));
      for (const [i, { other, question, action, words: text, own }] of edits.entries()) {
        const page = other ? right : left;
        const id = action === "visit" ? `${question}-${i}` : question;
        const value = `${i}: ${text}`;
        switch (action) {
          case "write": {
            words.set(id, value);
            page.changeReplies(agent, (before) => ({
              ...before,
              words: { ...before.words, [id]: value },
            }));
            break;
          }
          case "pick": {
            const selection = { text: value, own };
            picked.set(id, selection);
            const shown = new Map(Object.entries(page.repliesTo(agent).picked));
            shown.set(id, selection);
            page.changeReplies(agent, (before) => ({
              ...before,
              picked: Object.fromEntries(shown),
            }));
            break;
          }
          case "look": {
            looks.set(id, i);
            page.changeReplies(agent, (before) => ({
              ...before,
              looks: { ...before.looks, [id]: i },
            }));
            break;
          }
          case "visit": {
            at = id;
            page.changeReplies(agent, (before) => ({ ...before, at: id }));
            break;
          }
          case "close": {
            const closed = own && at !== undefined ? [id, at] : [id];
            picked.delete(id);
            looks.delete(id);
            words.delete(id);
            if (at && closed.includes(at)) {
              at = undefined;
            }
            page.forgetReplies(agent, closed);
            break;
          }
        }
        const expected = {
          picked: Object.fromEntries(picked),
          looks: Object.fromEntries(looks),
          words: Object.fromEntries(words),
          ...(at !== undefined && { at }),
        };
        const empty = at === undefined && !picked.size && !looks.size && !words.size;
        const kept = device.getItem(`unsent/replies/${agent}`);
        expect(kept === null ? null : JSON.parse(kept)).toEqual(empty ? null : expected);
        expect(page.repliesTo(agent)).toEqual(expected);
      }
    }),
  );
});
