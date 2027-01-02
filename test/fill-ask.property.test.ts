import { expect, it } from "vite-plus/test";
import { readAnswers } from "../src/asks.ts";
import { filledLine, parseFillAsk, suggestedIn } from "../src/fill-ask.ts";
import { fc } from "./property.ts";

const words = fc.string({ minLength: 1, maxLength: 60 }).filter((one) => one.trim() !== "");
const choices = fc.uniqueArray(words, {
  minLength: 1,
  maxLength: 80,
  selector: (one) => one.trim().replaceAll(/\s+/g, " "),
});
const field = fc.oneof(
  fc.record({ kind: fc.constantFrom("password", "code", "text") }),
  choices.chain((options) =>
    fc.record(
      {
        kind: fc.constant("select"),
        options: fc.constant(options),
        value: fc.constantFrom(...options),
        other: fc.boolean(),
      },
      { requiredKeys: ["kind", "options"] },
    ),
  ),
  choices.chain((options) =>
    fc.record(
      {
        kind: fc.constant("multi_select"),
        options: fc.constant(options),
        values: fc.subarray(options),
        other: fc.boolean(),
      },
      { requiredKeys: ["kind", "options"] },
    ),
  ),
);
const form = fc
  .array(field, { minLength: 1, maxLength: 6 })
  .map((fields) => fields.map((one, index) => ({ label: `Field ${index}`, ...one })));

it("takes back any answer to a form it let an agent ask, whatever is chosen", async () => {
  await fc.assert(
    fc.property(form, (fields) => {
      let asked;
      try {
        asked = parseFillAsk({ site: "example.com", fields });
      } catch (error) {
        expect(String(error)).toContain("too long");
        return;
      }
      for (const one of asked.fields) {
        if (one.kind === "select" || one.kind === "multi_select") {
          expect(one.options).toEqual(expect.arrayContaining([...suggestedIn(one).chosen]));
        }
      }
      const text = asked.fields
        .map((one) =>
          filledLine(one, {
            chosen:
              one.kind === "multi_select"
                ? one.options
                : one.kind === "select" && one.other
                  ? []
                  : suggestedIn(one).chosen,
            ...("other" in one && one.other && { other: "x".repeat(300) }),
          }),
        )
        .join("\n");
      expect(readAnswers([{ id: "a", text }])).toEqual([{ id: "a", text: text.trim() }]);
    }),
  );
});
