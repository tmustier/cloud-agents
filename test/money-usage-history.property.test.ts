import { rejects } from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { expect, it } from "vite-plus/test";
import { historyCounts } from "../src/usage.ts";
import { fc } from "./property.ts";

const exchange = fc.record({
  model: fc.constantFrom("small", "big"),
  name: fc.constantFrom("read", "__proto__", "toString"),
  parts: fc.array(fc.string({ unit: "grapheme", maxLength: 8 }), { maxLength: 4 }),
});
const page = fc.array(exchange, { minLength: 1, maxLength: 5 });

it("a failed or slower scan cannot overwrite a longer one, and resuming matches a fresh count through gaps in entry numbers", async () => {
  await fc.assert(
    fc.property(page, page, page, async (initial, middle, last) => {
      const stored = new Map<string, unknown>();
      const kv = {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As with SyncKvStorage, the caller names what is stored.
        get: <T>(key: string) => structuredClone(stored.get(key)) as T | undefined,
        put: (key: string, value: unknown) => {
          stored.set(key, structuredClone(value));
        },
      };
      const all = [...initial, ...middle, ...last];
      const entries = all.map(({ model, name, parts }, i) => ({
        id: i * 2,
        model: [
          { ...fauxAssistantMessage(""), provider: "demo", model },
          {
            role: "toolResult" as const,
            toolName: name,
            toolCallId: String(i),
            timestamp: i,
            isError: false,
            content: parts.map((text) => ({ type: "text" as const, text })),
          },
        ],
      }));
      const start = (initial.length - 1) * 2;
      const end = (all.length - 1) * 2;
      await historyCounts(kv, async function* (after) {
        expect(after).toBe(-1);
        yield entries.slice(0, initial.length);
      });
      await rejects(
        historyCounts(kv, async function* (after) {
          expect(after).toBe(start);
          yield entries.slice(initial.length);
          throw new Error("Interrupted");
        }),
        /Interrupted/,
      );
      await historyCounts(kv, async function* (after) {
        expect(after).toBe(start);
        yield entries.slice(initial.length, -last.length);
        await historyCounts(kv, async function* (cursor) {
          expect(cursor).toBe(start);
          for (const entry of entries.filter((e) => e.id > cursor)) {
            yield [entry];
          }
        });
      });
      const { through, requests, tools } = await historyCounts(kv, async function* (after) {
        expect(after).toBe(end);
        yield [];
      });
      expect(through).toBe(end);
      for (const model of new Set(all.map((r) => r.model))) {
        expect(requests.get(`demo/${model}`)).toBe(all.filter((r) => r.model === model).length);
      }
      for (const name of new Set(all.map((r) => r.name))) {
        const own = all.filter((r) => r.name === name);
        expect(tools.get(name)).toEqual({
          name,
          calls: own.length,
          characters: own.flatMap((r) => r.parts).join("").length,
        });
      }
    }),
  );
});
