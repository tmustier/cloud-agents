import { afterEach, expect, it, vi } from "vite-plus/test";
import { readWorkerIssue, workerIssuesUrl } from "../src/worker-watch.ts";
import { WorkerWatches } from "../src/worker-watches.ts";
import { GitHubWatches } from "../src/github-watches.ts";
import { readGitHubDelivery, WEBHOOK_EVENTS } from "../src/github-watch.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

vi.mock("agents/lifecycle", () => ({ LifecycleCapability: class {} }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const agent = fc.constantFrom("amy", "ben", "cal");
const service = fc.constantFrom("shop", "lab", "cart");
const change = fc.record({ agent, service, op: fc.constantFrom("add", "add", "stop", "clear") });

it("one Cloudflare event reaches each matching agent, even when a neighbour fails", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(change, { maxLength: 20 }),
      fc.array(service),
      fc.uuid(),
      agent,
      async (changes, services, event, broken) => {
        const sql = nodeSql();
        const model = new Map<string, Set<string>>();
        const attempts: Array<string> = [];
        let down = true;
        const open = () =>
          new WorkerWatches(sql, async (who, id, text) => {
            attempts.push(who);
            expect(id).toBe(`cloudflare:${event}`);
            expect(text).toContain("Missing price");
            if (down && who === broken) {
              throw new Error("lost receipt");
            }
          });
        const book = open();
        for (const { agent: who, service: name, op } of changes) {
          const watching = model.get(who) ?? new Set<string>();
          model.set(who, watching);
          if (op === "add") {
            book.add(who, name);
            watching.add(name);
          } else if (op === "clear") {
            book.remove(who);
            watching.clear();
          } else {
            book.remove(who, workerIssuesUrl(name));
            watching.delete(name);
          }
        }
        const issue = readWorkerIssue({
          alert_type: "workers_observability_real_time_issue",
          event_id: event,
          data: {
            issue: {
              id: "price",
              title: "Missing price",
              services: services.map((name) => ({ name })),
            },
          },
        });
        if (!issue) {
          throw new Error("alert not recognised");
        }
        const expected = [...model]
          .flatMap(([who, names]) => (services.some((name) => names.has(name)) ? [who] : []))
          .sort();
        if (expected.includes(broken)) {
          await expect(book.tell(issue)).rejects.toThrow("lost receipt");
        } else {
          await book.tell(issue);
        }
        expect(attempts.sort()).toEqual(expected);
        down = false;
        attempts.length = 0;
        await open().tell(issue);
        expect(attempts.sort()).toEqual(expected);
      },
    ),
  );
});

const repo = "orchard/tools";
const sha = "abc1234def";
const issue = { number: 7, state: "open" };
const pull = { ...issue, pull_request: {}, head: { sha } };
const author = { author_association: "MEMBER", user: { login: "dev", type: "User" } };

const epoch = Date.parse("2026-01-01T00:00:00Z");

function github(hear: (agent: string, id: string, text: string) => Promise<void>) {
  const sql = nodeSql();
  const open = () =>
    new GitHubWatches(
      sql,
      () => "test",
      () => "https://example.org/hook",
      async () => {},
      hear,
    );
  const api = new Map<string, unknown>([
    ["hooks", { id: 42 }],
    ["hooks/42", { events: WEBHOOK_EVENTS }],
    ["issues/7", pull],
    ["pulls/7", pull],
    ["issues/7/comments", []],
    ["pulls/7/reviews", []],
    ["pulls/7/comments", []],
    ["commits/main", { sha }],
    [`commits/${sha}/check-suites`, { check_suites: [] }],
    [`commits/${sha}/check-runs`, { check_runs: [] }],
    [`commits/${sha}/status`, { statuses: [] }],
  ]);
  vi.stubGlobal("fetch", async (input: string) => {
    const key = new URL(input).pathname.slice(`/repos/${repo}/`.length);
    if (!api.has(key)) {
      throw new Error(`unexpected request: ${input}`);
    }
    return Response.json(api.get(key));
  });
  return { api, open };
}

it("a failed GitHub wake does not block other agents and only unacknowledged news needs retry", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray(["amy", "ben", "cal"], { minLength: 2 }),
      agent,
      fc.constantFrom("comment", "checks", "none", "closed"),
      fc.nat(),
      async (agents, broken, kind, id) => {
        let now = epoch;
        vi.spyOn(Date, "now").mockImplementation(() => now);
        const attempts: Array<string> = [];
        let down = true;
        const ids = new Set<string>();
        const { api, open } = github(async (who, key) => {
          ids.add(key);
          attempts.push(who);
          expect(key).toMatch(/^github:https:\/\/github.com\/orchard\/tools\//);
          if (down && who === broken) {
            throw new Error("lost receipt");
          }
        });
        const book = open();
        const commit = kind === "checks" || kind === "none";
        for (const who of agents) {
          await book.add(who, commit ? { repo, ref: "main" } : { repo, number: 7 });
        }
        if (kind === "checks") {
          api.set(`commits/${sha}/status`, {
            statuses: [{ id, context: "build", state: "success" }],
          });
        }
        now += 600_000;
        const news =
          kind === "comment"
            ? readGitHubDelivery("issue_comment", {
                action: "created",
                issue,
                comment: { ...author, id },
              })
            : kind === "closed"
              ? readGitHubDelivery("pull_request", {
                  action: "closed",
                  pull_request: { ...pull, closed_at: new Date(now).toISOString() },
                })
              : readGitHubDelivery("check_suite", {
                  action: "completed",
                  check_suite: { head_sha: sha },
                });
        if (!news) {
          throw new Error("missed webhook");
        }
        const failed = agents.filter((who) => who === broken);
        if (failed.length > 0) {
          await expect(book.tell(repo, news)).rejects.toThrow("lost receipt");
        } else {
          await book.tell(repo, news);
        }
        expect(attempts.sort()).toEqual([...agents].sort());
        expect([...book.addresses().keys()].sort()).toEqual(
          kind === "comment" ? [...agents].sort() : failed,
        );
        attempts.length = 0;
        down = false;
        await open().tell(repo, news);
        await open().tell(repo, news);
        expect(attempts).toEqual(failed);
        expect(ids.size).toBe(1);
        expect(open().addresses().size).toBe(kind === "comment" ? agents.length : 0);
      },
    ),
  );
});
