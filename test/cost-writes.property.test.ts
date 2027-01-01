import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Bills, PlanPrice } from "../src/bills.ts";
import {
  USUAL_ALERTS,
  USUAL_CACHE_ALERTS,
  USUAL_SLEEP,
  USUAL_WARMTH,
} from "../src/cost-settings.ts";
import { placesOf, withCostProject, withoutAgents } from "../web/usage-model.ts";
import { answerPage } from "./answer-page.ts";
import { fc } from "./property.ts";

afterEach(() => vi.unstubAllGlobals());

const month = "2026-12";
const other = "2026-11";
const initial: Bills = {
  month,
  months: [other, month],
  days: [],
  keys: [],
  plans: [{ provider: "a" }, { provider: "b", monthly: 20 }],
  settings: {
    alerts: USUAL_ALERTS,
    sleep: USUAL_SLEEP,
    cache: USUAL_CACHE_ALERTS,
    warm: USUAL_WARMTH,
  },
  sources: [
    { source: "job:one", isChosen: false },
    { source: "job:two", isChosen: true, project: "mine" },
  ],
};

const edits = fc.array(
  fc.oneof(
    fc.record({ provider: fc.constantFrom("a", "b"), monthly: fc.option(fc.nat(500)) }),
    fc.record({ quiet: fc.integer({ min: 1, max: 60 }) }),
    fc.record({ day: fc.nat(100) }),
  ),
  { minLength: 1, maxLength: 10 },
);

it("applies each save to every month, even before the first read or between the two parts of a bill", async () => {
  await fc.assert(
    fc.asyncProperty(edits, fc.boolean(), fc.boolean(), async (changes, early, fails) => {
      const { kept } = await answerPage();
      const { answers, THIS_MONTH, keepPlanPrice, keepCostSettings } =
        await import("../web/answers.ts");
      kept.storeOnDevice("bills", withoutAgents(initial));
      const now = answers.bills(THIS_MONTH);
      const past = answers.bills(other);
      const first = Promise.withResolvers<Response>();
      const last = Promise.withResolvers<Response>();
      const next = Promise.withResolvers<void>();
      vi.stubGlobal("fetch", (url: string) => {
        if (url.includes(other)) {
          return first.promise;
        }
        if (url.includes("kept")) {
          return Promise.resolve(Response.json({ ...initial, isOld: true }));
        }
        next.resolve();
        return last.promise;
      });
      const pending = past.look();
      const current = early ? now.look() : undefined;
      if (early) {
        await next.promise;
      }
      const prices = new Map<string, number | null>([
        ["a", null],
        ["b", 20],
      ]);
      const settings = structuredClone({
        alerts: USUAL_ALERTS,
        sleep: USUAL_SLEEP,
        cache: USUAL_CACHE_ALERTS,
        warm: USUAL_WARMTH,
      });
      const plans = (): Array<PlanPrice> =>
        Array.from(prices, ([provider, monthly]) =>
          monthly === null ? { provider } : { provider, monthly },
        );
      for (const change of changes) {
        if ("provider" in change) {
          const { provider, monthly } = change;
          prices.set(provider, monthly);
          keepPlanPrice(monthly === null ? { provider } : { provider, monthly });
        } else if ("quiet" in change) {
          settings.sleep.quiet = change.quiet;
          keepCostSettings({ sleep: { ...settings.sleep } });
        } else {
          settings.alerts.day = change.day;
          keepCostSettings({ alerts: { ...settings.alerts } });
        }
        expect(now.known()).toMatchObject({ isWhole: early, value: { plans: plans(), settings } });
        expect(kept.answerOnDevice("bills")).toMatchObject({
          plans: plans(),
          settings,
          sources: [],
        });
      }
      first.resolve(Response.json({ ...initial, month: other }));
      await pending;
      expect(past.known().value).toEqual({ ...initial, month: other, plans: plans(), settings });
      if (early) {
        if (fails) {
          last.reject(new Error("Offline"));
        } else {
          last.resolve(Response.json({ ...initial, days: ["2026-12-01"] }));
        }
        await current;
        expect(now.known().problem !== undefined).toBe(fails);
        expect(now.known().value).toMatchObject({
          days: fails ? [] : ["2026-12-01"],
          plans: plans(),
          settings,
          sources: initial.sources,
        });
      }
      vi.stubGlobal("fetch", async () => Response.json(initial));
      await now.refresh();
      expect(now.known().value).toEqual(initial);
    }),
  );
});

it("counts scheduled jobs together except for individual overrides, even on replay or when a choice is taken back", async () => {
  await fc.assert(
    fc.property(fc.string({ minLength: 1 }), fc.boolean(), (name, inherits) => {
      const project = { id: "new", name };
      const assign = (bills: Bills) =>
        withCostProject(bills, "jobs", project, {
          source: "jobs",
          project: project.id,
          isChosen: true,
        });
      const assigned = assign(initial);
      expect(assign(assigned)).toEqual(assigned);
      const places = placesOf([], assigned.projects, assigned.sources);
      expect(places.projectOf({ source: "job:two" })).toBe("mine");
      expect(places.projectName(places.projectOf({ source: "job:one" }))).toBe(name);
      const source = "job:two";
      const home = { source, isChosen: inherits, ...(inherits && { project: project.id }) };
      const removed = withCostProject(assigned, source, undefined, home);
      expect(placesOf([], removed.projects, removed.sources).projectOf({ source })).toBe(
        inherits ? project.id : "jobs",
      );
    }),
  );
});
