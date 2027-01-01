import { CLOUDFLARE } from "../src/sandbox-size";
import type { Observation } from "everystate";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Sandbox } from "../src/sandbox";
import type { Loose, SandboxActivity, WorkspaceSnapshotRecord } from "../src/sandbox";
import type { SandboxMachine } from "../src/sandbox-machine";
import { assertConforms } from "./conform";
import { fc } from "./property";
import { fake, setUp } from "./sandbox-fixture";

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

function setUpPausable() {
  const state = {
    running: false,
    paused: false,
    left: "",
    unsaved: false,
    restoring: false,
    record: undefined as WorkspaceSnapshotRecord | undefined,
    loose: new Array<Loose>(),
    whileUploading: () => {},
  };
  let activity: SandboxActivity | undefined;
  const machine: SandboxMachine = {
    get running() {
      return state.running;
    },
    get paused() {
      return state.paused;
    },
    image: "e2b/test",
    instance: "e2b",
    sizes: CLOUDFLARE,
    fetchesFaster: false,
    network: "proxy",
    builtInSkills: false,
    antigravity: false,
    desktop: false,
    shellEnv: {},
    configure: async () => {},
    start: async () => {
      const resumed = state.paused;
      state.running = true;
      state.paused = false;
      return resumed ? "resumed" : "fresh";
    },
    pause: async () => {
      state.running = false;
      state.paused = true;
    },
    destroy: async () => {
      state.running = false;
      state.paused = false;
    },
    setInactivityTimeout: async () => {},
    allocation: () => undefined,
    exec: async (args) => {
      const command = args.at(-1) ?? "";
      const text = command.includes("/run/commands/*") ? state.left : "";
      return {
        stdin: null,
        stdout: new Blob([text]).stream(),
        stderr: new Blob([`\narchive-bytes:${new Blob([text]).size}\n`]).stream(),
        exitCode: Promise.resolve(0),
        kill: () => {},
        output: async () => ({
          stdout: new TextEncoder().encode(text).buffer,
          stderr: new ArrayBuffer(0),
          exitCode: 0,
        }),
      };
    },
  };
  const files = fake<R2Bucket>({
    put: async () => {
      state.whileUploading();
    },
    delete: async () => {},
  });
  const options: ConstructorParameters<typeof Sandbox>[0] = {
    machine,
    profile: {
      selected: () => undefined,
      load: async () => null,
      select: () => {},
      save: async () => true,
    },
    id: "pausable",
    agentId: "agent",
    usesSettings: () => false,
    loadSettings: async () => ({ route: "off" }),
    loadOwner: async () => "ada",
    egress: () => fake<Fetcher>({}),
    kb: fake<R2Bucket>({ head: async () => null, get: async () => null }),
    files,
    loadWorkspace: async () => state.record,
    saveWorkspaceRecord: async (record) => {
      state.record = record;
    },
    loose: { get: () => state.loose, set: (loose) => void (state.loose = loose) },
    saveChanges: async () => {},
    keepAlive: async () => {},
    unsaved: { get: () => state.unsaved, set: (on) => void (state.unsaved = on) },
    restoring: { get: () => state.restoring, set: (on) => void (state.restoring = on) },
    tellAgent: () => {},
    restored: async () => {},
    folder: () => "/workspace",
    nextFolder: { get: () => undefined, take: () => {} },
    project: {
      get: () => undefined,
      prepared: () => {},
      images: async () => undefined,
      imageTools: async () => new Response(),
      keepImage: async () => true,
      checkedOut: async () => {},
    },
    secrets: async () => "",
    awake: async () => {},
    activity: {
      get: () => activity,
      put: (next) => {
        activity = next;
      },
    },
  };
  const sandbox = new Sandbox(options);
  return {
    sandbox,
    state,
    restart: async () => {
      const next = new Sandbox(options);
      await next.keepAfterRestart();
      return next;
    },
  };
}

const pausableEvent = fc.oneof(
  advance,
  activity,
  fc.constantFrom("cold", "idle", "working", "programs", "stop"),
  fc.array(fc.oneof(advance, activity), { maxLength: 3 }),
);

it("follows SandboxLifecycle for pausable sandboxes without background-program grace", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(pausableEvent, { minLength: 1, maxLength: 20 }), async (events) => {
      const { sandbox, restart, state } = setUpPausable();
      let machine = sandbox;
      const trace: Array<Observation> = [];
      const observe = (action: string, params?: Array<unknown>, delay?: number) => {
        const remaining = Math.max(0, machine.restsAt - Date.now()) / minute;
        trace.push({
          action,
          params,
          state: {
            pausable: true,
            running: machine.running,
            paused: state.paused,
            remaining,
            delay,
          },
        });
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
        state.unsaved = during !== undefined;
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
        state.whileUploading = () => {};
        if (saving) {
          observe("FinishSave", undefined, delay);
        } else {
          observe("Alarm", [probe], delay);
        }
      };
      await machine.ready();
      observe("Start");
      for (const step of events) {
        if (step === "stop") {
          if (state.paused && !machine.running) {
            state.unsaved = false;
            await machine.stop();
            observe("DestroyPaused");
          }
          continue;
        }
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
        await alarm("programs");
        expect(state.paused).toBe(true);
      }
      if (state.paused) {
        state.unsaved = false;
        await machine.stop();
        observe("DestroyPaused");
      }
      expect(machine.running).toBe(false);
      expect(state.paused).toBe(false);
      assertConforms("SandboxLifecycle", trace);
      vi.clearAllTimers();
    }),
  );
});
