import { expect, it } from "vite-plus/test";
import type { Bills } from "../src/bills.ts";
import { costText, percentText } from "../web/figure-text.ts";
import {
  chargedBy,
  chargesOf,
  isIn,
  placesOf,
  pressed,
  projectRows,
  sourceRows,
  totalOf,
  withoutAgents,
} from "../web/usage-model.ts";
import type { Charge } from "../web/usage-model.ts";
import { fc } from "./property.ts";

const days = ["2028-02-01", "2028-02-02", "2028-02-03", "2028-02-04", "2028-02-05"];
const day = fc.constantFrom(...days);
const price = fc.integer({ min: -512, max: 1024 }).map((n) => n / 1024);
const line = fc.record({ day, cost: price, agentId: fc.constantFrom("private-a", "private-b") });
const bill = fc.record({
  cloudflare: fc.array(
    fc.record({
      day,
      product: fc.constantFrom("workers", "r2"),
      cost: price,
      source: fc.constantFrom("worker:private-one", "r2:private-two"),
    }),
  ),
  github: fc.array(
    fc.record({
      day,
      product: fc.constantFrom("Actions", "Storage"),
      cost: price,
      minutes: fc.nat(100),
      worth: price,
      repo: fc.constant("demo/private-app"),
    }),
  ),
  e2b: fc.array(line),
  sailbox: fc.array(line),
  covered: fc.array(line),
  keys: fc.array(
    fc.record({
      day,
      model: fc.constantFrom("blue/small", "blue/big", "green/lab/huge"),
      cost: price,
      agentId: fc.constantFrom("private-a", "private-b"),
    }),
  ),
});

const parts = (rows: Array<Charge>) =>
  chargedBy(rows, (r) => `${r.day} ${r.service} ${r.part}`).sort((a, b) =>
    a.key.localeCompare(b.key),
  );

const sum = (rows: Array<{ cost: number }>) => rows.reduce((n, r) => n + r.cost, 0);

it("a bill without the agents preserves service parts, days, minutes and allowances but neither adds subscriptions nor loses credits", async () => {
  await fc.assert(
    fc.property(bill, ({ cloudflare, github, sailbox, ...rest }) => {
      const bills: Bills = {
        month: "2028-02",
        months: ["2028-02"],
        days,
        cloudflare: { plan: 5, rows: cloudflare },
        github: { rows: github, included: 18 },
        sailbox: { rows: sailbox },
        plans: [{ provider: "green", monthly: 35 }],
        sources: [{ source: "worker:private-one", project: "a", isChosen: true }],
        ...rest,
      };
      const kept = withoutAgents(structuredClone(bills));
      expect(JSON.stringify(kept)).not.toContain("private-");
      expect(withoutAgents(kept)).toEqual(kept);
      expect(kept).toMatchObject({
        plans: bills.plans,
        cloudflare: { plan: 5 },
        github: { included: 18 },
        days,
      });
      const charges = chargesOf(bills);
      expect(parts(chargesOf(kept))).toEqual(parts(charges));
      for (const d of days) {
        const on = (row: { day: string }) => row.day === d;
        const onGitHub = github.filter(on);
        const expected = new Map([
          ["github", sum(onGitHub)],
          ["cloudflare", sum(cloudflare.filter(on))],
          ["e2b", sum(rest.e2b.filter(on))],
          ["sailbox", sum(sailbox.filter(on))],
          ...["blue", "green"].map(
            (provider) =>
              [
                provider,
                sum(rest.keys.filter((r) => on(r) && r.model.startsWith(`${provider}/`))),
              ] as const,
          ),
        ]);
        const own = charges.filter(on);
        const actual = chargedBy(own, (r) => r.service);
        for (const [service, cost] of expected) {
          expect(actual.find((r) => r.key === service)?.cost ?? 0).toBe(cost);
        }
        expect(totalOf(own)).toEqual({
          cost: [...expected.values()].reduce((a, b) => a + b, 0),
          minutes: onGitHub.reduce((n, r) => n + r.minutes, 0),
        });
        expect(kept.github?.rows.filter(on).reduce((n, r) => n + (r.worth ?? 0), 0)).toBe(
          onGitHub.reduce((n, r) => n + r.worth, 0),
        );
      }
    }),
  );
});

it("each unassigned charge and credit follows its source into a project without offsetting its API price", async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({ day, cost: price, source: fc.constantFrom("r2:photos", "worker:album") }),
      ),
      fc.nat(1024),
      (entries, covered) => {
        const charges = chargesOf({
          keys: [],
          cloudflare: { plan: 5, rows: entries.map((entry) => ({ ...entry, product: "r2" })) },
        });
        const bySource = sourceRows(charges);
        const worth = covered / 1024;
        const billed = entries.reduce((total, e) => total + e.cost, 0);
        for (const source of ["r2:photos", "worker:album"]) {
          const subtotal = entries
            .filter((e) => e.source === source)
            .reduce((total, e) => total + e.cost, 0);
          expect(bySource.find((row) => row.key === source)?.cost ?? 0).toBe(subtotal);
        }
        for (const move of [false, true]) {
          const project = { id: "art", name: "Art" };
          const places = placesOf(
            [{ id: "a", project }],
            [project],
            move
              ? ["r2:photos", "worker:album"].map((source) => ({
                  source,
                  project: project.id,
                  isChosen: true,
                }))
              : [],
          );
          const { projects, others } = projectRows(
            charges,
            [{ agentId: "a", cost: worth }],
            places,
          );
          expect(projects).toEqual(
            worth === 0 && (!move || billed === 0)
              ? []
              : [{ key: project.id, billed: move ? billed : 0, worth }],
          );
          expect(others).toEqual(
            move ? [] : bySource.map(({ key, cost }) => ({ key, billed: cost, worth: 0 })),
          );
        }
      },
    ),
  );
});

it("a day selection includes both ends either way round, a third press clears it", async () => {
  await fc.assert(
    fc.property(day, day, day, (a, b, c) => {
      const one = pressed(undefined, a);
      const selected = (span: typeof one) => days.filter((d) => isIn(span, d));
      expect(selected(one)).toEqual([a]);
      const two = pressed(one, b);
      expect(two).toEqual(pressed(pressed(undefined, b), a));
      if (a === b) {
        expect(two).toBeUndefined();
      } else {
        const i = days.indexOf(a);
        const j = days.indexOf(b);
        expect(selected(two)).toEqual(days.slice(Math.min(i, j), Math.max(i, j) + 1));
        expect(pressed(two, c)).toBeUndefined();
      }
      expect(selected(undefined)).toEqual(days);
    }),
  );
});

it("dollars keep their sign down to a fraction of a cent, and shares round to within half a percentage point", async () => {
  await fc.assert(
    fc.property(
      fc.oneof(
        fc.integer({ min: -9, max: 9 }),
        fc.integer({ min: -900_000_000, max: 900_000_000 }),
      ),
      fc.nat(10_000),
      (mills, basis) => {
        const amount = costText(mills / 1000);
        if (mills !== 0 && Math.abs(mills) < 5) {
          expect(amount).toBe(mills < 0 ? ">-$0.01" : "<$0.01");
        } else {
          expect(amount).toMatch(/^-?\$[\d,]+\.\d\d$/);
          expect(Number(amount.replaceAll(/[$,.]/g, ""))).toBe(
            Math.sign(mills) * Math.floor((Math.abs(mills) + 5) / 10),
          );
        }
        const share = percentText(basis / 10_000);
        if (basis > 0 && basis < 100) {
          expect(share).toBe("<1%");
        } else {
          expect(share).toMatch(/^\d+%$/);
          expect(Math.abs(Number.parseInt(share, 10) * 100 - basis)).toBeLessThanOrEqual(50);
        }
      },
    ),
  );
});
