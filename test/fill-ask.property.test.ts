import { expect, it } from "vite-plus/test";
import { readAnswers, readAsks } from "../src/asks.ts";
import { filledLine, parseFillAsk, suggestedIn } from "../src/fill-ask.ts";
import { cachedAgents } from "../web/cached-rows.ts";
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

const AGENT = {
  id: "a",
  name: "A",
  task: "T",
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 1,
  updatedAt: 1,
};
const several = fc.uniqueArray(
  words.filter((one) => one.trim() === one),
  { minLength: 2, maxLength: 10 },
);
const asked = fc.oneof(
  form.map((fields) => ({ fill: { site: "example.com", fields } })),
  several.chain((labels) =>
    fc.record({
      options: fc.constant(labels.map((label) => ({ label }))),
      multiple: fc.constant(true),
      picks: fc.subarray(labels),
    }),
  ),
);

it("keeps the row of an agent on the device with whatever question it may ask", async () => {
  await fc.assert(
    fc.property(asked, (one) => {
      const asks = readAsks({ questions: [{ question: "Ready?", ...one }] }, [], 1);
      if (asks instanceof Error) {
        expect(asks.message).toContain("too long");
        return;
      }
      const row = { ...AGENT, asks };
      expect(cachedAgents(JSON.parse(JSON.stringify([row])))).toEqual([row]);
    }),
  );
});
