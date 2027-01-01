import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { api } from "../web/api.ts";
import { draftEdit } from "../src/drafts.ts";
import { parseJsonObject } from "../src/parse.ts";
import { controlCases, fake } from "./node-worker.ts";
import { storage } from "./page-data.ts";
import { fc } from "./property.ts";

const loadDrafts = () => import("../web/draft.ts");
type Drafts = Awaited<ReturnType<typeof loadDrafts>>;
type Page = { local: ReturnType<typeof storage>; tab: ReturnType<typeof storage> };
/** When a request arrives and how long its answer takes, in ms; undefined when that is lost. */
type Trip = { arrives: number | undefined; answers: number | undefined };

const onPage = new AsyncLocalStorage<Page>();
const GIVES_UP_MS = 30_000;
const AT_ONCE: Trip = { arrives: 0, answers: 0 };
let trips: Array<Trip> = [];
let control: ReturnType<ReturnType<typeof controlCases>["fresh"]>["control"];

const ask = async <T>(work: () => T, signal?: AbortSignal): Promise<T> => {
  const { arrives, answers } = trips.shift() ?? AT_ONCE;
  return new Promise((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(new DOMException("Given up", "AbortError")));
    setTimeout(() => reject(new TypeError("offline")), GIVES_UP_MS);
    if (arrives !== undefined) {
      setTimeout(() => {
        const answer = work();
        if (answers !== undefined) {
          setTimeout(() => resolve(answer), answers);
        }
      }, arrives);
    }
  });
};

vi.mock("../web/api.ts", () => ({
  api: {
    draft: (key: string, revision: string, next: boolean, signal?: AbortSignal) =>
      ask(() => {
        const draft = control.draftVersion(key, revision, next);
        return { ...draft, message: partsOf(draft.message) };
      }, signal),
    keepDraft: (...[key, body, , signal]: Parameters<typeof api.keepDraft>) => {
      const edit = draftEdit(parseJsonObject(JSON.stringify(body)));
      if (edit === undefined) {
        throw new Error("The Worker refuses this as a draft");
      }
      return ask(() => control.editDraft(key, edit), signal);
    },
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  const later = setTimeout;
  vi.stubGlobal("setTimeout", (run: () => void, ms?: number) => later(AsyncResource.bind(run), ms));
  for (const [name, kind] of [
    ["localStorage", "local"],
    ["sessionStorage", "tab"],
  ] as const) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get: () => onPage.getStore()?.[kind],
    });
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const KEY = "agent";
const partsOf = (json: string): Array<unknown> => {
  const parts: unknown = JSON.parse(json);
  return Array.isArray(parts) ? parts : [];
};
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A device with the agent's chat open, as its message box uses the page's drafts. */
class Device {
  #page: Page = { local: storage(), tab: storage() };
  #drafts!: Drafts;
  box = "";
  isTouched = false;

  in<T>(run: (drafts: Drafts) => T): T {
    return onPage.run(this.#page, () => run(this.#drafts));
  }

  async open() {
    vi.resetModules();
    this.#drafts = await loadDrafts();
    this.isTouched = false;
    this.in((drafts) => {
      drafts.adoptUnsentDrafts();
      drafts.saveDrafts();
      this.box = drafts.storedDraft(KEY).join("");
      drafts.takeReturned(KEY, () => {});
    });
    await this.look();
  }

  async reload() {
    this.in((drafts) => drafts.saveDrafts());
    const { local, tab } = this.#page;
    // What the page before still does reaches neither the device nor the tab.
    Object.assign(this.#page, { local: storage(), tab: storage() });
    this.#page = { local, tab };
    await this.open();
  }

  write(text: string) {
    this.box = text;
    this.isTouched = true;
    this.in((drafts) => drafts.storeDraft(KEY, text === "" ? [] : [text], true));
  }

  async #read(accepts: () => boolean, next: boolean) {
    const page = this.#page;
    void this.in((drafts) => drafts.newerDraft(KEY, accepts, next)).then(
      (message) => {
        if (message !== undefined && page === this.#page) {
          this.box = message.join("");
          this.isTouched = false;
        }
      },
      () => {},
    );
    await pass(0);
  }

  look = () => this.#read(() => !this.isTouched, false);
  switch = () => this.#read(() => true, true);
}

const ms = fc.constantFrom(0, 40, 300, 900, 5000);
const trip = fc.record({
  arrives: fc.option(fc.oneof(ms, fc.constant(GIVES_UP_MS + 5000)), { nil: undefined, freq: 6 }),
  answers: fc.option(ms, { nil: undefined, freq: 5 }),
});
const step = fc.record({
  on: fc.nat(1),
  does: fc.constantFrom("write", "write", "write", "clear", "look", "switch", "reload"),
  then: fc.constantFrom(0, 0, 100, 300, 800, 3000, 40_000),
});

it("keeps what each of two devices wrote last, once, and tells both of every copy, over any connection", async () => {
  using cases = controlCases("control", fake({ OWNER: "owner" }));
  await fc.assert(
    fc.asyncProperty(
      fc.array(step, { minLength: 1, maxLength: 10 }),
      fc.array(trip, { maxLength: 15 }),
      async (steps, connection) => {
        vi.clearAllTimers();
        ({ control } = cases.fresh());
        trips = [...connection];
        const devices = [new Device(), new Device()];
        for (const device of devices) {
          await device.open();
        }
        /** What was written and not yet written over or cleared, by whoever had it in their box. */
        const open = new Set<string>();
        for (const [index, { on, does, then }] of steps.entries()) {
          const device = devices[on];
          if (device === undefined) {
            throw new Error("No such device");
          }
          if (does === "write" || does === "clear") {
            open.delete(device.box);
            const text = does === "clear" ? "" : `Words ${index}`;
            if (text !== "") {
              open.add(text);
            }
            device.write(text);
          } else {
            await device[does]();
          }
          await pass(then);
        }
        await vi.runAllTimersAsync();
        trips = [];
        for (const device of devices) {
          device.in((drafts) => drafts.saveDrafts());
        }
        await pass(1000);
        const kept: Array<string> = [];
        for (let revision = "", next = true; next && kept.length < 20;) {
          const copy = control.draftVersion(KEY, revision, revision !== "");
          const text = partsOf(copy.message).join("");
          next = copy.revision !== "" && !kept.includes(text);
          if (next) {
            kept.push(text);
          }
          revision = copy.revision;
        }
        expect(kept.toSorted()).toEqual([...open].toSorted());
        for (const device of devices) {
          device.isTouched = false;
          await device.look();
          await pass(100);
          const { box } = device;
          expect(box === "" || open.has(box)).toBe(true);
          expect(device.in((drafts) => drafts.copiesOf(KEY))).toBe(
            open.size === 1 && box !== "" ? 0 : open.size,
          );
        }
      },
    ),
  );
});
