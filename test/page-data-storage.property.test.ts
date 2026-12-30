import { expect, it, vi } from "vite-plus/test";
import { reserveSession } from "../web/owner.ts";
import {
  dropUnsent,
  hasUnsent,
  parkWriting,
  pickUpWriting,
  putUnsent,
  unsentOf,
} from "../web/unsent.ts";
import { fc } from "./property.ts";

function storage() {
  const data = new Map<string, string>();
  return {
    full: false,
    clear: () => data.clear(),
    get length() {
      return data.size;
    },
    getItem: (name: string) => data.get(name) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    setItem(name: string, value: string) {
      if (this.full) {
        throw new DOMException("full", "QuotaExceededError");
      }
      data.set(name, value);
    },
    removeItem: (name: string) => data.delete(name),
  };
}

const device = storage();
vi.stubGlobal("localStorage", device);
vi.stubGlobal("sessionStorage", storage());
const names = ["message/one", "replies/two", "draft/new"];
const writer = fc.constantFrom("ella", "élise", "pat@example.test");
const words = fc.string({ unit: "grapheme", maxLength: 8 });

it("recovers the last unsent edit for each writer when the device fills, empties or changes hands", async () => {
  const edit = fc.record({
    name: fc.constantFrom(...names),
    text: fc.option(words),
    full: fc.boolean(),
  });
  await fc.assert(
    fc.property(
      writer,
      fc.array(fc.oneof(edit, edit, writer), { maxLength: 35 }),
      (first, steps) => {
        device.clear();
        sessionStorage.clear();
        const expected = new Map<string, string>();
        let here = first;
        const open = () => {
          device.full = false;
          reserveSession(here);
          pickUpWriting(here);
        };
        open();
        for (const step of [...steps, first]) {
          if (typeof step === "string") {
            parkWriting(here, true);
            here = step;
            open();
          } else {
            device.full = step.full;
            const key = `${here}/${step.name}`;
            if (step.text === null) {
              dropUnsent(step.name);
              expected.delete(key);
            } else {
              putUnsent(step.name, { written: [step.text] });
              expected.set(key, step.text);
            }
          }
          const actual = unsentOf<{ written: Array<string>; writer: string }>("");
          for (const name of names) {
            const value = expected.get(`${here}/${name}`);
            expect(hasUnsent(name)).toBe(value !== undefined);
            expect(actual.get(name)).toEqual(
              value === undefined ? undefined : { written: [value], writer: here },
            );
          }
        }
      },
    ),
  );
});
