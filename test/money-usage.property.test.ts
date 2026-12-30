import { expect, it } from "vite-plus/test";
import { costByDay, sumOf } from "../src/usage.ts";
import type { UsageRow } from "../src/usage.ts";
import {
  cachedShare,
  chargedBy,
  chargesOf,
  costBelow,
  NO_PROJECT,
  placesOf,
  sharesOf,
  tokensOf,
  usageWithoutAgents,
} from "../web/usage-model.ts";
import { fc } from "./property.ts";

const days = ["2026-12-30", "2026-12-31", "2027-01-01"];
const row = fc.record({
  day: fc.constantFrom(...days),
  model: fc.constantFrom("red/small", "red/big", "blue/studio/large"),
  agentId: fc.constantFrom("private-a", "private-b", "private-c"),
  input: fc.nat(1000),
  output: fc.nat(1000),
  cacheRead: fc.nat(10_000),
  cacheWrite: fc.nat(100),
  cost: fc.nat(1024).map((n) => n / 1024),
});

function count(rows: Array<UsageRow>) {
  const total = (counter: "cost" | "input" | "output" | "cacheRead" | "cacheWrite") =>
    rows.reduce((n, one) => n + one[counter], 0);
  return {
    input: total("input"),
    output: total("output"),
    cacheRead: total("cacheRead"),
    cacheWrite: total("cacheWrite"),
    cost: total("cost"),
  };
}

const dayModel = (r: UsageRow) => `${r.day} ${r.model}`;
const dayAgent = (r: UsageRow) => `${r.day} ${r.agentId}`;

it("accounts for every token and dollar in each breakdown, including the copy kept without names", async () => {
  await fc.assert(
    fc.property(fc.array(row), (rows) => {
      const report = {
        since: 1,
        days,
        rows,
        byKey: ["red"],
        projects: [{ id: "private-id", name: "private-name" }],
      };
      const kept = usageWithoutAgents(structuredClone(report));
      expect(JSON.stringify(kept)).not.toContain("private-");
      expect(usageWithoutAgents(kept)).toEqual(kept);
      expect(kept).toMatchObject({ since: 1, days, byKey: ["red"] });
      const whole = count(rows);
      const { input, output, cacheRead, cacheWrite } = whole;
      const sent = input + cacheRead + cacheWrite;
      expect(tokensOf(whole)).toBe(sent + output);
      expect(cachedShare(whole)).toBe(sent === 0 ? undefined : cacheRead / sent);
      for (const keyOf of [
        dayModel,
        dayAgent,
        (r: UsageRow) => r.model,
        (r: UsageRow) => r.agentId,
        (r: UsageRow) => r.day,
      ]) {
        const shares = sharesOf(rows, keyOf);
        expect(sumOf(shares)).toEqual(whole);
        expect(shares.map(({ key }) => key).sort()).toEqual([...new Set(rows.map(keyOf))].sort());
        for (const share of shares) {
          expect(share).toEqual({
            key: share.key,
            ...count(rows.filter((r) => keyOf(r) === share.key)),
          });
        }
        expect(shares.map(({ cost }) => cost)).toEqual(
          shares.map(({ cost }) => cost).sort((a, b) => b - a),
        );
      }
      const byDay = costByDay(rows);
      expect(byDay).toHaveLength(new Set(rows.map(dayAgent)).size);
      for (const { day, agentId, cost } of byDay) {
        expect(cost).toBe(count(rows.filter((r) => r.day === day && r.agentId === agentId)).cost);
      }
      expect(kept.rows).toHaveLength(new Set(rows.map(dayModel)).size);
      expect(sharesOf(kept.rows, dayModel)).toEqual(sharesOf(rows, dayModel));
    }),
  );
});

const alpha = { id: "a", name: "Art", repo: "demo/art" };
const beta = { id: "b", name: "Books" };
const tools = { id: "t", name: "Tools", repo: "demo/tools" };
const team = fc.array(
  fc.record({ parent: fc.option(fc.nat(), { nil: undefined }), inTools: fc.boolean(), use: row }),
  { minLength: 1, maxLength: 20 },
);

it("moving a family shifts earlier charges and model use but not work for another repository or the family's total", async () => {
  await fc.assert(
    fc.property(team, (members) => {
      const paths: Array<Array<string>> = [];
      const inTools = new Set<string>();
      const agents = members.map(({ parent, inTools: worksInTools, use }, i) => {
        const id = String(i);
        const path = i === 0 || parent === undefined ? [] : (paths[parent % i] ?? []);
        paths.push([...path, id]);
        const parentId = path.at(-1);
        if (parentId !== undefined && worksInTools) {
          inTools.add(id);
        }
        return {
          id,
          parentId,
          usageCost: use.cost,
          repo: worksInTools ? "DEMO/Tools" : parentId === undefined ? "demo/art" : undefined,
        };
      });
      const rows = members.map(({ use }, i) => ({ ...use, agentId: String(i) }));
      const charges = chargesOf({ keys: rows });
      const heads = paths.map((path) => path[0]);
      for (const { id } of agents) {
        const descendants = rows.filter((r, i) => r.agentId !== id && paths[i]?.includes(id));
        expect(costBelow(agents, id)).toBe(count(descendants).cost);
      }
      for (const project of [alpha, beta, undefined]) {
        const places = placesOf(
          agents
            .map((agent, i) => ({ ...agent, project: heads[i] === "0" ? project : undefined }))
            .reverse(),
          [alpha, beta, tools],
        );
        expect(rows.map((r) => places.topOf(r.agentId))).toEqual(heads);
        const payers = paths.map((path, i) =>
          path.some((id) => inTools.has(id))
            ? tools.id
            : heads[i] === "0"
              ? (project?.id ?? NO_PROJECT)
              : NO_PROJECT,
        );
        expect(rows.map(places.projectOf)).toEqual(payers);
        const byProject = sharesOf(rows, places.projectOf);
        const bill = chargedBy(charges, places.projectOf);
        expect(sumOf(byProject)).toEqual(count(rows));
        for (const key of new Set(payers)) {
          const expected = count(rows.filter((_, i) => payers[i] === key));
          expect(byProject.find((r) => r.key === key)).toEqual({ key, ...expected });
          expect(bill.find((r) => r.key === key)?.cost).toBe(expected.cost);
        }
        for (const head of sharesOf(rows, (r) => places.topOf(r.agentId))) {
          expect(head).toEqual({
            key: head.key,
            ...count(rows.filter((_, i) => heads[i] === head.key)),
          });
        }
      }
    }),
  );
});
