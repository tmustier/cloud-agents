import { expect, it } from "vite-plus/test";
import { GitHubLedger } from "../src/github-costs.ts";
import { nodeSql } from "./node-sql.ts";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const MINUTE = 60_000;
const A = "a".repeat(40);
const B = "b".repeat(40);

function ledger() {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, owner TEXT)");
  sql.exec("INSERT INTO agents VALUES ('a1', 'ada'), ('a2', 'ada'), ('e1', 'eve')");
  return new GitHubLedger(sql);
}

/** GitHub, answering a path by the first key it holds, and recording what it was asked. */
function gitHub(answers: ReadonlyArray<readonly [part: string, answer: object]>, status = 200) {
  const asked: Array<string> = [];
  const ask = async (path: string): Promise<Response> => {
    asked.push(path);
    const answer = answers.find(([one]) => path.includes(one))?.[1];
    return answer === undefined
      ? new Response("{}", { status: 404 })
      : Response.json(answer, { status });
  };
  return { ask, asked };
}

const planless = async (path: string) =>
  path === "/user" ? Response.json({ login: "ada" }) : new Response("{}", { status: 404 });

let ids = 0;
const check = (app: string, name: string, start: number, seconds?: number, run = "1") => ({
  id: (ids += 1),
  app: { slug: app },
  name,
  started_at: new Date(start).toISOString(),
  completed_at: seconds === undefined ? null : new Date(start + seconds * 1000).toISOString(),
  details_url: `https://github.com/ada/app/actions/runs/${run}/job/9`,
});
const build = (start: number, seconds?: number) =>
  check("cloudflare-workers-and-pages", "Workers Builds: app", start, seconds);
const job = (start: number, seconds: number, run?: string) =>
  check("github-actions", "test", start, seconds, run);

const usage = (repositoryName: string, quantity: number, netAmount: number) => ({
  usageItems: [
    {
      product: "Actions",
      sku: "Actions Linux",
      unitType: "Minutes",
      quantity,
      grossAmount: quantity * 0.006,
      netAmount,
      repositoryName,
    },
  ],
});
const DAY = "year=2026&month=12&day=26";

it("gives a commit's builds and jobs to the agent that pushed it last before they began", async () => {
  const book = ledger();
  book.notePushes("a1", [{ repo: "ada/app", sha: A }], NOW - 60 * MINUTE);
  book.notePushes("a2", [{ repo: "ada/app", sha: A }], NOW - 40 * MINUTE);
  const { ask } = gitHub([
    [
      "/check-runs",
      {
        check_runs: [
          build(NOW - 59 * MINUTE, 90),
          build(NOW - 39 * MINUTE, 60),
          job(NOW - 59 * MINUTE, 61),
          job(NOW - 58 * MINUTE, 600, "2"),
          check("some-linter", "lint", NOW - 59 * MINUTE, 600),
        ],
      },
    ],
    [
      "/actions/runs",
      {
        workflow_runs: [
          { id: 1, event: "push" },
          { id: 2, event: "schedule" },
        ],
      },
    ],
    [DAY, usage("Ada/App", 10, 0.03)],
    ["/billing/usage", { usageItems: [] }],
    ["/user", { login: "ada", plan: { name: "pro" } }],
  ]);
  await book.readChecks(ask, NOW);
  expect(book.builds("2026-12")).toEqual(
    new Map([
      [
        "2026-12-26",
        new Map([
          ["a1", 1.5],
          ["a2", 1],
        ]),
      ],
    ]),
  );
  await book.readUsage(ask, NOW);
  const bill = book.bill("ada", "2026-12");
  expect(bill).toMatchObject({ readAt: NOW, included: 18 });
  // The push's job ran 61 seconds, which GitHub bills as 2 of the day's 10 minutes; nobody pushed the rest.
  expect(bill.rows.map(({ agentId, minutes }) => [agentId, minutes])).toEqual([
    ["a1", 2],
    [undefined, 8],
  ]);
  expect(bill.rows[0]?.cost).toBeCloseTo(0.006);
  expect(bill.rows[0]?.worth).toBeCloseTo(0.012);
  expect(book.spentByAgent().get("a1")?.minutes).toBe(2);
  expect(book.bill("eve", "2026-12").rows.every(({ agentId }) => agentId === undefined)).toBe(true);
});

it("asks about a commit until its checks are finished, or for half an hour when none began", async () => {
  const book = ledger();
  book.notePushes(
    "a1",
    [
      { repo: "ada/app", sha: A },
      { repo: "ada/gone", sha: B },
    ],
    NOW,
  );
  const running = gitHub([["ada/app", { check_runs: [build(NOW + MINUTE)] }]]);
  await book.readChecks(running.ask, NOW + 40 * MINUTE);
  expect(running.asked).toHaveLength(2);
  expect(book.builds("2026-12").size).toBe(0);

  const finished = gitHub([["ada/app", { check_runs: [build(NOW + MINUTE, 120)] }]]);
  await book.readChecks(finished.ask, NOW + 60 * MINUTE);
  expect(finished.asked).toHaveLength(1);
  expect(finished.asked[0]).toContain("ada/app");
  expect(book.builds("2026-12").get("2026-12-26")?.get("a1")).toBe(2);

  await book.readChecks(finished.ask, NOW + 26 * 60 * MINUTE);
  expect(finished.asked).toHaveLength(1);
});

it("stops asking about commits once GitHub refuses one", async () => {
  const book = ledger();
  book.notePushes(
    "a1",
    Array.from({ length: 40 }, (_, index) => ({
      repo: "ada/app",
      sha: index.toString(16).padStart(40, "0"),
    })),
    NOW,
  );
  const asked: Array<string> = [];
  const ask = async (path: string) => {
    asked.push(path);
    return new Response("{}", { status: 403 });
  };
  await book.readChecks(ask, NOW + MINUTE);
  expect(book.problemOf("checks")).toContain("403");
  expect(asked.length).toBeLessThan(40);
});

it("reads charges from last month at first, then only the latest days, and says what went wrong", async () => {
  const book = ledger();
  const first = gitHub([
    ["/billing/usage", usage("ada/app", 5, 0.03)],
    ["/user", { login: "ada" }],
  ]);
  await book.readUsage(first.ask, NOW);
  expect(first.asked).toContain("/users/ada/settings/billing/usage?year=2026&month=11&day=1");
  expect(first.asked).toHaveLength(1 + 30 + 26);
  expect(book.bill("ada", "2026-11").rows).toHaveLength(30);
  expect(book.bill("ada", "2026-12").included).toBeUndefined();

  const refused = gitHub([["/user", { message: "Bad credentials" }]], 401);
  await book.readUsage(refused.ask, NOW + MINUTE);
  expect(book.bill("ada", "2026-12").problem).toBe(
    'GitHub answered 401: {"message":"Bad credentials"}',
  );
  expect(book.bill("ada", "2026-12").rows).toHaveLength(26);

  const later = gitHub([
    ["/billing/usage", { usageItems: [] }],
    ["/user", { login: "ada" }],
  ]);
  await book.readUsage(later.ask, NOW + 2 * MINUTE);
  expect(later.asked).toHaveLength(1 + 4);
  expect(book.bill("ada", "2026-12").rows).toHaveLength(22);
  expect(book.bill("ada", "2026-12").problem).toBeUndefined();

  await book.readUsage(planless, NOW + 3 * MINUTE);
  expect(book.bill("ada", "2026-12").problem).toContain("needs to read Plan");
});
