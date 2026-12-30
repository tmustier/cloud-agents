import { expect, it } from "vite-plus/test";
import { GitHubLedger } from "../src/github-costs.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const boundary = Date.parse("2027-01-01");
const now = boundary + 10 * 60_000;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const job = fc.record({
  agentId: fc.constantFrom("a", "b", "other"),
  kind: fc.constantFrom("push", "schedule", "build"),
  start: fc.constantFrom(boundary - 1, boundary),
  seconds: fc.oneof(fc.constantFrom(0, 60, 61), fc.nat(300)),
});
const item = fc
  .record({
    day: fc.constantFrom("2026-12-31", "2027-01-01"),
    quantity: fc.integer({ min: -1, max: 10 }),
    net: fc.integer({ min: -10, max: 100 }),
    sku: fc.constantFrom("linux", "mac"),
  })
  .map((line) => ({ ...line, net: Math.min(line.net, line.quantity * 6) }));

it("reconciles GitHub minutes, net spend and credits after repeated checks and late schedule labels", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(job), fc.array(item), async (jobs, items) => {
      const sql = nodeSql();
      sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
      sql.exec("INSERT INTO agents VALUES ('a','ada'), ('b','ada'), ('other','eve')");
      const book = new GitHubLedger(sql);
      const repo = "ada/site";
      const checks = jobs.map(({ agentId, kind, start, seconds }, index) => {
        const id = index + 1;
        const sha = id.toString(16).padStart(40, "0");
        const push = [{ repo, sha }];
        book.notePushes(agentId, push, start);
        book.notePushes("other", push, start - 120_000);
        book.notePushes(agentId, push, start);
        const check = {
          id,
          app: { slug: kind === "build" ? "cloudflare-workers-and-pages" : "github-actions" },
          name: "Workers Builds: site",
          started_at: new Date(start).toISOString(),
          completed_at: new Date(start + seconds * 1000).toISOString(),
          details_url: `https://github.com/${repo}/actions/runs/${id}/job/1`,
        };
        return { sha, check, id, kind };
      });
      for (const includesRun of [false, true, true, false]) {
        await book.readChecks(async (path) => {
          const match = checks.find(({ sha }) => path.includes(sha));
          if (!match) {
            throw new Error(path);
          }
          return path.includes("/check-runs")
            ? Response.json({ check_runs: [match.check] })
            : Response.json({
                workflow_runs: includesRun ? [{ id: match.id, event: match.kind }] : [],
              });
        }, now);
        expect(book.problemOf("checks")).toBeUndefined();
      }
      for (const lines of [items, items.toReversed()]) {
        await book.readUsage(async (path) => {
          if (path === "/user") {
            return Response.json({ login: "ada" });
          }
          const params = new URL(path, "https://api.github.com").searchParams;
          const day = dayOf(
            Date.UTC(
              Number(params.get("year")),
              Number(params.get("month")) - 1,
              Number(params.get("day")),
            ),
          );
          return Response.json({
            usageItems: lines
              .filter((i) => i.day === day)
              .map(({ sku, quantity, net }) => ({
                product: "Actions",
                sku,
                unitType: "Minutes",
                repositoryName: "Ada/Site",
                quantity,
                grossAmount: quantity * 0.006,
                netAmount: net / 1000,
              })),
          });
        }, now);
        expect(book.problemOf("usage")).toBeUndefined();
      }
      const spent = new Map<string, number>();
      for (const date of [boundary - 1, boundary]) {
        const day = dayOf(date);
        const month = day.slice(0, 7);
        const { rows } = book.bill("ada", month);
        const lines = items.filter((i) => i.day === day);
        const quantity = lines.reduce((n, i) => n + i.quantity, 0);
        const cost = lines.reduce((n, i) => n + i.net, 0) / 1000;
        expect(
          rows.every(
            (r) =>
              r.day === day && r.repo === repo && r.product === "Actions" && r.agentId !== "other",
          ),
        ).toBe(true);
        expect(rows.reduce((n, r) => n + r.cost, 0)).toBeCloseTo(cost, 12);
        expect(rows.reduce((n, r) => n + (r.minutes ?? 0), 0)).toBeCloseTo(quantity, 12);
        expect(rows.reduce((n, r) => n + (r.worth ?? 0), 0)).toBeCloseTo(quantity * 0.006, 12);
        const actions = jobs.filter((j) => j.start === date && j.kind === "push");
        const minutes = (id?: string) =>
          actions.reduce(
            (n, j) =>
              n +
              (id === undefined || id === j.agentId ? Math.max(1, Math.ceil(j.seconds / 60)) : 0),
            0,
          );
        for (const id of ["a", "b", "other"]) {
          const expected = quantity <= 0 ? 0 : minutes(id) / Math.max(quantity, minutes());
          const share = cost * expected;
          spent.set(id, (spent.get(id) ?? 0) + share);
          const builds = jobs
            .filter((j) => j.start === date && j.kind === "build" && j.agentId === id)
            .reduce((n, j) => n + j.seconds, 0);
          expect(book.builds(month).get(day)?.get(id) ?? 0).toBeCloseTo(builds / 60, 12);
          const own = (id === "other" ? book.bill("eve", month).rows : rows).filter(
            (r) => r.agentId === id,
          );
          expect(own.reduce((n, r) => n + r.cost, 0)).toBeCloseTo(share, 12);
          expect(own.reduce((n, r) => n + (r.minutes ?? 0), 0)).toBeCloseTo(
            quantity * expected,
            12,
          );
        }
      }
      const actual = book.spentByAgent();
      for (const [id, cost] of spent) {
        expect(actual.get(id)?.cost ?? 0).toBeCloseTo(cost, 12);
      }
    }),
  );
});
