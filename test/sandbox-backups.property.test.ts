import { rejects } from "node:assert/strict";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { fc } from "./property";
import { FIRST, FOLDER, setUp } from "./sandbox-fixture";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function earlier() {
  const made = setUp();
  const second = `${FOLDER}/workspace-2.tar.zst`;
  made.r2.set(FIRST, "first");
  made.r2.set(second, "second");
  made.state.record = {
    image: "old",
    r2Key: second,
    savedAt: 2,
    previous: { r2Key: FIRST, savedAt: 1 },
  };
  return made;
}

const step = fc.record({
  cut: fc.constantFrom("upload", "before", "after", "none"),
  next: fc.constantFrom("restore", "trim", "undo"),
  routine: fc.boolean(),
});

it("can restore either recorded generation through resets before and after publication", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
      const { state, r2, restart } = earlier();
      let saved = ["second", "first"];
      let machine = await restart();
      await machine.ready();
      for (const [i, { cut, next, routine }] of steps.entries()) {
        state.files = `write ${i}`;
        machine.noteWork();
        const interrupt = (at: string) => {
          if (cut === at) {
            throw new Error("reset");
          }
        };
        state.whileUploading = () => interrupt("upload");
        state.publishing = interrupt;
        const saving = machine.saveWorkspace(routine);
        if (cut === "none") {
          await saving;
        } else {
          await rejects(saving, /reset/);
        }
        if (cut === "after" || cut === "none") {
          saved = [state.files, ...saved.slice(0, 1)];
        }
        state.running = false;
        state.publishing = () => {};
        state.whileUploading = () => {};
        machine = await restart();
        if (next === "trim") {
          expect(await machine.keepLatestBackup()).toBe(true);
          saved.length = 1;
        } else if (next === "undo" && saved.length > 1) {
          await machine.usePreviousBackup();
          saved.reverse();
        }
        const keys = [state.record?.r2Key, state.record?.previous?.r2Key].filter(
          (key) => key !== undefined,
        );
        expect(keys.map((key) => r2.get(key))).toEqual(saved);
        const noted = new Set([...keys, ...state.loose.map(({ key }) => key)]);
        expect([...r2.keys()].filter((key) => !noted.has(key))).toEqual([]);
        await machine.ready();
        expect(state.files).toBe(saved[0]);
      }
      vi.clearAllTimers();
    }),
  );
});

it("retains the last whole backup until a newer one is whole", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (changes) => {
      const { state, r2, sandbox } = earlier();
      await sandbox.ready();
      let whole = "second";
      for (const [i, changed] of changes.entries()) {
        state.files = `write ${i}`;
        state.changedWhilePacked = changed;
        sandbox.noteWork();
        await sandbox.saveWorkspace();
        if (!changed) {
          whole = state.files;
        }
        const lastGood = changed ? state.record?.previous : state.record;
        expect(r2.get(lastGood?.r2Key ?? "")).toBe(whole);
        expect(lastGood?.changedWhilePacked).toBeUndefined();
        expect(sandbox.dirty).toBe(changed);
        expect(r2.size).toBe(2);
      }
      vi.clearAllTimers();
    }),
  );
});

it("starts from the chosen generation when maintenance and a start overlap", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("trim", "delete", "undo"),
      fc.boolean(),
      async (operation, other) => {
        const { sandbox, state, r2 } = earlier();
        const first =
          operation === "trim"
            ? sandbox.keepLatestBackup()
            : operation === "delete"
              ? sandbox.deleteBackups()
              : sandbox.usePreviousBackup();
        if (other) {
          expect(await sandbox.deleteBackups()).toBe(false);
        }
        await Promise.all([first, sandbox.ready()]);
        expect(state.files).toBe(
          operation === "delete" ? "" : operation === "undo" ? "first" : "second",
        );
        expect(state.files).toBe(r2.get(state.record?.r2Key ?? "") ?? "");
        vi.clearAllTimers();
      },
    ),
  );
});
