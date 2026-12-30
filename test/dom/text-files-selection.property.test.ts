// @vitest-environment jsdom
import { expect, it } from "vite-plus/test";
import { locationIn, placeIn, rangeOf, rangesOf } from "../../web/text-place.ts";
import { fc } from "../property.ts";

const words = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 8 }),
  fc.constantFrom("", " \n", "é", "🔎", "تاريخ"),
);

it("a selection quotes the same words after the page redraws them in different spans", async () => {
  await fc.assert(
    fc.property(words, fc.array(words), words, (first, pieces, last) => {
      const body = document.createElement("div");
      body.append(first);
      const start = body.childNodes.length;
      for (const text of pieces) {
        const tag = document.createElement("strong");
        tag.textContent = text;
        body.append(tag);
      }
      const range = document.createRange();
      range.setStart(body, start);
      range.setEnd(body, body.childNodes.length);
      body.append(last);
      const place = placeIn(body, range);
      const expected = pieces.join("").trim();
      if (expected === "") {
        expect(place).toBeUndefined();
        return;
      }
      if (place === undefined) {
        throw new Error("Selection lost");
      }
      expect(
        rangesOf(body, place)
          .map((piece) => piece.toString())
          .join(""),
      ).toBe(expected);
      body.textContent = first + pieces.join("") + last;
      const found = rangeOf(body, place);
      if (found === undefined) {
        throw new Error("Range lost");
      }
      expect(found.toString()).toBe(expected);
      expect(placeIn(body, found)).toEqual(place);
    }),
  );
});

it("a spreadsheet comment names the original numbered row of the first selected cell", async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 2, max: 1_048_576 }), words, words, (number, other, value) => {
      const table = document.createElement("table");
      const earlier = table.insertRow();
      earlier.dataset["row"] = "1";
      earlier.insertCell().textContent = other;
      const row = table.insertRow();
      row.dataset["row"] = String(number);
      row.insertCell().textContent = "";
      row.insertCell().textContent = ` ${value} €10 `;
      const range = document.createRange();
      range.selectNodeContents(row);
      const place = placeIn(table, range);
      if (place === undefined) {
        throw new Error("Expected a selection");
      }
      expect(locationIn(table, place)).toBe(`, row ${number}`);
    }),
  );
});
