import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { api } from "../web/api.ts";
import {
  adoptUnsentDrafts,
  copiesOf,
  draftRevision,
  forgetSavedDrafts,
  newerDraft,
  saveDrafts,
  storeDraft,
  storedDraft,
} from "../web/draft.ts";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

const device = storage();
const first = storage();
const other = storage();
const words = fc.string({ unit: "grapheme", maxLength: 10 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", device);
  vi.stubGlobal("sessionStorage", first);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reset() {
  forgetSavedDrafts();
  device.clear();
  first.clear();
  other.clear();
}

it("keeps competing edits from two tabs until each is saved, even across a late acknowledgement and both tabs closing", async () => {
  const save = vi.spyOn(api, "keepDraft");
  const edits = fc.array(words, { minLength: 1, maxLength: 5 });
  await fc.assert(
    fc.asyncProperty(
      edits,
      edits,
      fc.constantFrom("late", "offline", "not yet"),
      fc.boolean(),
      async (left, right, state, offline) => {
        reset();
        const written: Array<string> = [];
        const saveNow: typeof api.keepDraft = async (_key, { message }) => {
          written.push(message.join(""));
          return { count: written.length };
        };
        const reply = Promise.withResolvers<void>();
        save.mockImplementation(async (...args) => {
          await reply.promise;
          if (state === "offline") {
            throw new TypeError("offline");
          }
          return saveNow(...args);
        });
        for (const text of left) {
          storeDraft("new", ["left " + text]);
        }
        if (state !== "not yet") {
          saveDrafts();
        }
        vi.stubGlobal("sessionStorage", other);
        for (const text of right) {
          storeDraft("new", ["right " + text]);
        }
        vi.stubGlobal("sessionStorage", first);
        reply.resolve();
        await vi.advanceTimersByTimeAsync(0);
        vi.clearAllTimers();
        first.clear();
        other.clear();
        adoptUnsentDrafts();
        if (offline) {
          save.mockRejectedValue(new TypeError("offline"));
          saveDrafts();
          await vi.runAllTimersAsync();
        }
        save.mockImplementation(saveNow);
        saveDrafts();
        await vi.runAllTimersAsync();
        expect(written.toSorted()).toEqual(["left " + left.at(-1), "right " + right.at(-1)]);
        expect(device.length).toBe(0);
      },
    ),
  );
});

it("only asks the browser to finish a draft after the page closes if the encoded body fits", async () => {
  const save = vi.spyOn(api, "keepDraft").mockResolvedValue({ count: 1 });
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("a", "🚀", "字", "العربية", "أ", '"'),
      fc.nat(59_999),
      async (unit, characters) => {
        reset();
        save.mockClear();
        const text = unit.repeat(Math.floor(characters / unit.length));
        storeDraft("new", [text]);
        saveDrafts();
        await vi.runAllTimersAsync();
        const call = save.mock.calls[0];
        if (!call) {
          throw new Error("missing save");
        }
        const [, body, outlivesPage] = call;
        expect(body.message).toEqual([text]);
        const bytes = Buffer.byteLength(JSON.stringify(body));
        if (bytes > 65_536) {
          expect(outlivesPage).toBe(false);
        }
        if (bytes <= 60_000) {
          expect(outlivesPage).toBe(true);
        }
      },
    ),
  );
});

it("gives an explicit draft switch priority over background reads, and typing priority over every read", async () => {
  const read = vi.spyOn(api, "draft");
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.boolean(),
      fc.option(words),
      fc.integer({ min: 1, max: 5 }),
      async (order, switching, edit, refreshes) => {
        reset();
        let serial = 0;
        read.mockImplementation(async (_key, _revision, chosen) => {
          const revision = chosen ? "chosen" : `auto ${++serial}`;
          return order.schedule(
            Promise.resolve({ message: [revision], revision, count: 2 }),
            revision,
          );
        });
        const tasks = [newerDraft("new")];
        if (switching) {
          tasks.push(newerDraft("new", () => true, true));
          await Promise.resolve();
        }
        for (let i = 0; i < refreshes; i += 1) {
          tasks.push(newerDraft("new"));
        }
        if (edit !== null) {
          storeDraft("new", [edit]);
        }
        const updates = await order.waitFor(Promise.all(tasks));
        const wanted = switching ? "chosen" : `auto ${refreshes + 1}`;
        expect(updates.filter((one) => one !== undefined)).toEqual(edit === null ? [[wanted]] : []);
        expect(storedDraft("new")).toEqual([edit ?? wanted]);
        expect(draftRevision("new")).toBe(edit === null ? wanted : "");
        expect(copiesOf("new")).toBe(edit === null ? 2 : 0);
      },
    ),
  );
});
