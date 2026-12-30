import { afterEach, expect, it, vi } from "vite-plus/test";
import { IDLE } from "../src/timeline.ts";
import type { Models, Workspace } from "../web/api.ts";
import { answerPage } from "./answer-page.ts";
import { fc } from "./property.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const text = fc.string({ unit: "grapheme", maxLength: 6 });
const role = fc.constantFrom("admin", "member");
const models: fc.Arbitrary<Models> = fc.record({
  default: fc.record({ model: text, thinking: text }),
  models: fc.array(
    fc.record({
      id: text,
      name: text,
      provider: text,
      thinking: fc.array(text),
      speeds: fc.array(fc.constantFrom("standard", "fast", "ultrafast")),
      contextWindow: fc.nat(),
    }),
    { maxLength: 3 },
  ),
});
const workspace: fc.Arbitrary<Workspace> = fc.record({
  me: fc.record({ owner: fc.constant("ada"), role, recordsUse: fc.boolean() }),
  sharing: fc.constantFrom("private", "view", "prompt"),
  members: fc.array(fc.record({ owner: text, displayName: text, disabled: fc.boolean() }), {
    maxLength: 5,
  }),
});
const damaged = fc.oneof(fc.constantFrom("{", "null", "{}", "[null]"), fc.json());

it("round-trips models and workspace, keeps the previous copy on quota and misses on broken shapes", async () => {
  await fc.assert(
    fc.asyncProperty(
      models,
      workspace,
      damaged,
      fc.boolean(),
      async (choices, people, raw, brokenRow) => {
        const { kept, items, storage } = await answerPage();
        kept.storeModels(choices);
        kept.storeWorkspace(people);
        storage.refused = "kept/models/1";
        kept.storeModels({ ...choices, models: [] });
        storage.refused = "kept/workspace/2";
        kept.storeWorkspace({ ...people, members: [] });
        expect(kept.storedModels()).toEqual(choices);
        expect(kept.storedWorkspace()).toEqual(people);
        items.set(
          "kept/models/1",
          brokenRow ? JSON.stringify({ ...choices, models: [...choices.models, null] }) : raw,
        );
        items.set(
          "kept/workspace/2",
          brokenRow ? JSON.stringify({ ...people, members: [...people.members, {}] }) : raw,
        );
        expect(kept.storedModels()).toBeUndefined();
        expect(kept.storedWorkspace()).toBeUndefined();
        items.set("kept/models/1", JSON.stringify({ models: choices.models }));
        items.set("kept/workspace/2", JSON.stringify({ members: people.members }));
        expect(kept.storedModels()).toBeUndefined();
        expect(kept.storedWorkspace()).toBeUndefined();
      },
    ),
  );
});

const answer = "kept/answer/";
const changeTab = fc.constantFrom("read", "clear", "replace", "oversize", "models", "workspace");
it("doesn't read or clear a new sign-in's data before hearing the storage event", async () => {
  await fc.assert(
    fc.asyncProperty(models, workspace, changeTab, text, async (choices, people, action, id) => {
      const { kept, items } = await answerPage();
      const key = `file/${id}`;
      items.set("kept/list-session", JSON.stringify({ id: "another", owner: "bea" }));
      items.set("kept/models/1", JSON.stringify(choices));
      items.set(
        "kept/workspace/2",
        JSON.stringify({ ...people, me: { owner: "bea", role: "admin" } }),
      );
      items.set(answer + key, '"another"');
      const before = new Map(items);
      switch (action) {
        case "read":
          expect(kept.answerOnDevice(key)).toBeUndefined();
          break;
        case "models":
          expect(kept.storedModels()).toBeUndefined();
          break;
        case "workspace":
          expect(kept.storedWorkspace()).toBeUndefined();
          break;
        case "clear":
          kept.dropDeviceAnswers();
          break;
        case "oversize":
          kept.storeOnDevice(key, "!".repeat(300_001));
          break;
        case "replace":
          kept.storeOnDevice(key, "old");
          break;
      }
      expect(items).toEqual(before);
      expect(kept.stillSignedInHere()).toBe(false);
      kept.storeOnDevice(key, "!".repeat(300_001));
      kept.dropDeviceAnswers();
      expect(items).toEqual(before);
    }),
  );
});

const keyed = ["changes/a", "file/b", "map/c", "view-size/__proto__"];
const size = fc.constantFrom(2, 10, 150_000, 199_999, 200_000, 200_001, 299_999, 300_000, 300_001);
const store = fc.record({
  name: fc.constantFrom(...keyed, "usage"),
  chars: size,
  full: fc.boolean(),
  read: fc.boolean(),
});
const content = (chars: number) => "a".repeat(chars - 2);

it("evicts oldest successful writes by serialized length, not reads, failed writes or unrelated answers", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(store, { minLength: 1, maxLength: 18 }), async (steps) => {
      const { kept, items, storage } = await answerPage();
      const saved = new Map<string, number>();
      let used = false;
      for (const { name, chars, full, read } of steps) {
        storage.refused = full ? answer + name : "";
        kept.storeOnDevice(name, content(chars));
        if (chars > 300_000) {
          saved.delete(name);
        } else if (!full) {
          saved.delete(name);
          saved.set(name, chars);
        }
        const individual = [...saved].filter(([key]) => key.includes("/"));
        let total = individual.reduce((sum, [, length]) => sum + length, 0);
        for (const [key, length] of individual) {
          if (total <= 600_000) {
            break;
          }
          saved.delete(key);
          total -= length;
        }
        for (const key of [...keyed, "usage"]) {
          expect(items.get(answer + key)?.length).toBe(saved.get(key));
        }
        if (read) {
          const oldest = saved.keys().next().value ?? name;
          const length = saved.get(oldest);
          expect(kept.answerOnDevice<string>(oldest)?.length).toBe(
            length === undefined ? undefined : length - 2,
          );
          used ||= length !== undefined;
        }
      }
      expect(kept.dropDeviceAnswers()).toBe(used);
      expect(kept.dropDeviceAnswers()).toBe(false);
      expect([...items.keys()].some((name) => name.startsWith(answer))).toBe(false);
    }),
  );
});

it("counts actual answers and chats even if the order index was damaged or did not fit", async () => {
  await fc.assert(
    fc.asyncProperty(damaged, fc.option(fc.nat(15)), fc.boolean(), async (raw, at, corrupt) => {
      const { kept, items, storage } = await answerPage();
      const chat = kept.chatFrom({ entries: [], live: IDLE });
      for (let i = 0; i < 16; i++) {
        if (i === 12 && corrupt) {
          items.set("kept/chats/1", raw);
        }
        storage.refused = at === i ? "kept/chats/1" : "";
        kept.keep(`chat-${i}`, chat, i, "now");
        expect(
          [...items.keys()].filter((key) => key.startsWith("kept/chat/")).length,
        ).toBeLessThanOrEqual(12);
        expect(items.has(`kept/chat/chat-${i}`)).toBe(true);
      }
      for (const [i, name] of keyed.entries()) {
        if (i === 2 && corrupt) {
          items.set("kept/each/1", raw);
        }
        storage.refused = at !== null && at % 4 === i ? "kept/each/1" : "";
        kept.storeOnDevice(name, content(300_000));
        expect(keyed.filter((key) => items.has(answer + key)).length).toBeLessThanOrEqual(2);
        expect(items.has(answer + name)).toBe(true);
      }
    }),
  );
});

it("limits memory to the 40 latest chats, including restores, and retains the 12 latest device writes", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.nat(20), { maxLength: 20 }),
      fc.integer({ min: 1, max: 12 }),
      async (extra, restores) => {
        const { kept, items } = await answerPage();
        const chat = kept.chatFrom({ entries: [], live: IDLE });
        const writes = [...Array.from({ length: 17 }, (_, i) => i), ...extra].map(String);
        for (const [version, id] of writes.entries()) {
          kept.keep(id, chat, version, "now");
        }
        const recent = [...new Set(writes.toReversed())].slice(0, 12);
        expect([...items.keys()].filter((key) => key.startsWith("kept/chat/")).sort()).toEqual(
          recent.map((id) => `kept/chat/${id}`).sort(),
        );
        for (let i = 0; i < 40; i++) {
          kept.keep(`memory/${i}`, chat, i, "never");
        }
        for (const id of recent.slice(0, restores)) {
          expect(kept.isKeptCurrent(id, writes.lastIndexOf(id))).toBe(true);
        }
        for (let i = 0; i < 40; i++) {
          expect(Boolean(kept.kept(`memory/${i}`))).toBe(i >= restores);
        }
      },
    ),
  );
});
