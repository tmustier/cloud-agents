import { expect, it } from "vite-plus/test";
import { SaidIndex } from "../src/said.ts";
import type { Found } from "../src/said.ts";
import type { SaidRow } from "../src/search-rank.ts";
import { lettersOf, SaidTexts } from "../web/said-texts.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const word = fc.constantFrom(
  "search",
  "Searching",
  "swipe",
  "swiping",
  "sea",
  "café",
  "Kraków",
  "src/agent.ts",
  "東京",
  "the",
  "İstanbul",
  "📍",
);
const gap = fc.constantFrom(" ", " — ", "\n\n", ", ", " **");
const said = fc
  .array(fc.tuple(word, gap), { minLength: 1, maxLength: 40 })
  .map((parts) => parts.flat().join("").normalize("NFC"));
const query = fc
  .array(
    fc.tuple(word, fc.integer({ min: 2, max: 12 })).map(([text, length]) => text.slice(0, length)),
    { minLength: 1, maxLength: 3 },
  )
  .map((words) => words.join(" "));

const messagesOf = (found: ReadonlyArray<Found>) =>
  found.map(({ agentId, row }) => `${agentId} ${row}`);
const agentsOf = (found: ReadonlyArray<Found>) => found.map(({ agentId }) => agentId).toSorted();

it("finds on the device the messages that the server finds in the owner's own threads", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), said), { minLength: 1, maxLength: 30 }),
      fc.array(query, { minLength: 1, maxLength: 4 }),
      fc.nat({ max: 29 }),
      (messages, queries, cut) => {
        const index = new SaidIndex(nodeSql());
        const now = Date.now();
        for (const [entry, [agent, text]] of messages.entries()) {
          const at = now - (messages.length - entry) * 60_000;
          index.add(`agent-${agent}`, [{ entry, at, part: 0, text }], true);
        }
        const texts = new SaidTexts();
        const rows = index.since().said;
        const add = (some: ReadonlyArray<SaidRow>) =>
          texts.add(
            some,
            some.map(([, , , , , text]) => lettersOf(text)),
          );
        add(rows.slice(0, cut));
        texts.search("sea");
        add(rows.slice(cut));
        for (const text of queries) {
          const here = texts.search(text, now);
          const there = index.search(text).found;
          // The index ranks those with the words in several messages by the rarity of each word.
          expect(agentsOf(here)).toEqual(agentsOf(there));
          if (text.split(" ").length === 1) {
            expect(messagesOf(here)).toEqual(messagesOf(there));
          }
          for (const { agentId, row, excerpt } of here) {
            const message = messages[Number(row.split("-")[0])];
            expect(`agent-${message?.[0]}`).toBe(agentId);
            expect(excerpt.length % 2).toBe(1);
            expect(excerpt.length).toBeGreaterThan(1);
            expect(message?.[1]).toContain(excerpt.join("").replace(/^…/, "").replace(/…$/, ""));
          }
        }
      },
    ),
  );
});

it("keeps each letter where it was", async () => {
  await fc.assert(
    fc.property(fc.string({ unit: "binary" }), (text) => {
      expect(lettersOf(text)).toHaveLength(text.length);
    }),
  );
});

it("says where it cuts a long message, around the words", () => {
  const texts = new SaidTexts();
  const text = `${"before ".repeat(50)}the kettle leaks at its gasket ${"after ".repeat(50)}`;
  texts.add([[1, "one", 7, null, 0, text]], [lettersOf(text)]);
  expect(texts.search("gask kettle")).toEqual([
    {
      agentId: "one",
      row: "7",
      at: 0,
      excerpt: [
        "…before before before the ",
        "kettle",
        " leaks at its ",
        "gasket",
        ` ${"after ".repeat(7).trim()}…`,
      ],
    },
  ]);
});
