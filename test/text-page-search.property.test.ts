import { expect, it } from "vite-plus/test";
import { SaidIndex } from "../src/said.ts";
import { hasWords, lettersApart, plain } from "../src/search-words.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const word = fc.constantFrom(
  "search",
  "scroll",
  "Kraków",
  "café",
  "סרט",
  "東京",
  "رقم",
  "𠮷野",
  "v2",
);

it("finds prefixes in any order, ignoring accents and case but not word boundaries", async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.tuple(word, fc.nat()), { minLength: 1 }),
      fc.constantFrom(" ", " — ", "\n", "\t", " 📍 "),
      fc.constantFrom("n", "7", "א", "𠮷", "𝟙"),
      (parts, gap, inside) => {
        const name = parts.map(([text]) => text).join(gap);
        const prefixes = parts.map(([text, at]) => {
          const letters = Array.from(text);
          return letters.slice(0, 1 + (at % letters.length)).join("");
        });
        const query = prefixes.reverse().join(" ").toUpperCase().normalize("NFD");
        expect(hasWords(plain(name), query)).toBe(true);
        expect(hasWords(plain(query), query)).toBe(true);
        expect(hasWords(plain(name), `${query} missing`)).toBe(false);
        expect(hasWords(plain(`${inside}search`), "search")).toBe(false);
      },
    ),
  );
});

const letter = fc.constantFrom("a", "b", "c", "d", "𠮷", "東", "א");
const short = fc.array(letter, { maxLength: 9 });

it("counts a single typo as one letter, even for letters outside the BMP", async () => {
  await fc.assert(
    fc.property(short, short, letter, letter, (left, right, a, b) => {
      const around = (middle: string) => left.join("") + middle + right.join("");
      expect(lettersApart(around(a), around(""), 1)).toBe(1);
      expect(lettersApart(around(""), around(a), 1)).toBe(1);
      expect(lettersApart(around(a), around(b), 1)).toBe(a === b ? 0 : 1);
      expect(lettersApart(around(a + b), around(b + a), 1)).toBe(a === b ? 0 : 1);
    }),
  );
});

it("caps the distance without changing any match within reach in either direction", async () => {
  await fc.assert(
    fc.property(short, short, fc.nat(2), (a, b, most) => {
      const first = a.join("");
      const second = b.join("");
      const distance = lettersApart(first, second, a.length + b.length);
      expect(distance).toBeGreaterThanOrEqual(Math.abs(a.length - b.length));
      expect(distance).toBeLessThanOrEqual(Math.max(a.length, b.length));
      const capped = Math.min(most + 1, distance);
      expect(lettersApart(first, second, most)).toBe(capped);
      expect(lettersApart(second, first, most)).toBe(capped);
    }),
    { examples: [[["a", "b"], ["b", "c", "d"], 1]] },
  );
});

it("can correct a single typo in words SQLite counts in code points", async () => {
  const index = new SaidIndex(nodeSql());
  const text = "𠮷野𠮷泉";
  index.add(
    "travel",
    [1, 2, 3].map((entry) => ({ entry, text, at: entry })),
  );
  await fc.assert(
    fc.property(fc.integer({ min: 0, max: 3 }), fc.constantFrom("都", "京", "𠀋"), (at, wrong) => {
      const query = Array.from(text).with(at, wrong).join("");
      expect(index.search(query, [], true)).toMatchObject({
        corrected: text,
        found: [{ agentId: "travel" }],
      });
    }),
  );
});
