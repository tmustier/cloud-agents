import type { Observation } from "everystate";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { assertConforms } from "./conform";
import { fc } from "./property";
import { setUp } from "./sandbox-fixture";

const minute = 60_000;
const advance = fc.constantFrom(1, 4, 5, 19, 20);
const activity = fc.constantFrom("owner", "work");
const event = fc.oneof(
  advance,
  activity,
  fc.constantFrom("cold", "idle", "working", "programs"),
  fc.array(fc.oneof(advance, activity), { maxLength: 4 }),
);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("follows SandboxLifecycle across cold alarms and activity during the last save", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(event, { minLength: 1, maxLength: 24 }), async (events) => {
      const { sandbox, restart, state } = setUp();
      let machine = sandbox;
      const trace: Array<Observation> = [];
      const observe = (action: string, params?: Array<unknown>, delay?: number) => {
        const remaining = Math.max(0, machine.restsAt - Date.now()) / minute;
        trace.push({ action, params, state: { running: machine.running, remaining, delay } });
      };
      const change = (step: number | "owner" | "work") => {
        if (typeof step === "number") {
          vi.setSystemTime(Date.now() + step * minute);
          observe("Advance", [step]);
        } else {
          if (step === "owner") {
            machine.noteInteraction();
          } else {
            machine.noteWork();
          }
          observe("Activity", [step === "owner"]);
        }
      };
      const alarm = async (probe: string, during?: Array<number | "owner" | "work">) => {
        state.left = probe;
        let saving = false;
        state.whileUploading = () => {
          if (during) {
            saving = true;
            observe("BeginSave");
            for (const step of during) {
              change(step);
            }
          }
        };
        const next = await machine.rest();
        const delay = next === undefined ? 0 : (next - Date.now()) / minute;
        if (saving) {
          observe("FinishSave", undefined, delay);
        } else {
          observe("Alarm", [probe], delay);
        }
      };
      for (const step of events) {
        if (!machine.running) {
          await machine.ready();
          observe("Start");
        }
        if (step === "cold") {
          machine = await restart();
          observe("Reconstruct");
        } else if (typeof step === "number" || step === "owner" || step === "work") {
          change(step);
        } else if (Array.isArray(step)) {
          await alarm("idle", step);
        } else {
          await alarm(step);
        }
      }
      if (machine.running) {
        observe("Quiet");
        change(20);
        await alarm("idle");
      }
      expect(machine.running).toBe(false);
      assertConforms("SandboxLifecycle", trace);
      vi.clearAllTimers();
    }),
  );
});

const minutes = fc.integer({ min: 1, max: 60 });
const sleep = fc.record({ quiet: minutes, programs: minutes, used: minutes });

it("honours changed sleep settings from the time of use, not the time of a deploy", async () => {
  await fc.assert(
    fc.asyncProperty(
      sleep,
      sleep,
      minutes,
      fc.boolean(),
      async (initial, revised, since, programs) => {
        let settings = initial;
        const { sandbox, state, restart } = setUp({ sleep: () => settings });
        await sandbox.ready();
        const seen = Date.now();
        sandbox.noteInteraction();
        vi.setSystemTime(seen + since * minute);
        const worked = Date.now();
        sandbox.noteWork();
        settings = revised;
        await sandbox.followSleep();
        state.left = programs ? "programs" : "";
        const due = Math.max(
          seen + revised.used * minute,
          worked + revised.quiet * minute,
          worked + (programs ? revised.programs : 0) * minute,
        );
        vi.setSystemTime(due - 1);
        expect(await (await restart()).rest()).toBe(due);
        vi.setSystemTime(due);
        expect(await (await restart()).rest()).toBeUndefined();
        expect(state.running).toBe(false);
        vi.clearAllTimers();
      },
    ),
  );
});
