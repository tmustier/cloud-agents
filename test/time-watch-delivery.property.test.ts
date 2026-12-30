import { rejects } from "node:assert/strict";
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
          await rejects(book.tell(issue), /lost receipt/);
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
          await rejects(book.tell(repo, news), /lost receipt/);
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

it("a late alarm result or receipt belongs to the watch it started with, not its replacement", async () => {
  await fc.assert(
    fc.asyncProperty(
      agent,
      fc.constantFrom("look", "receipt", "add"),
      fc.nat(10),
      fc.boolean(),
      async (who, pause, offset, duplicate) => {
        let now = epoch;
        vi.spyOn(Date, "now").mockImplementation(() => now);
        const entered = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        const wait = async () => {
          entered.resolve();
          await resume.promise;
        };
        const heard: Array<string> = [];
        const { api, open } = github(async (_who, key) => {
          heard.push(key);
          if (pause === "receipt") {
            await wait();
          }
        });
        const book = open();
        const target = { repo, ref: "main" };
        if (pause !== "add") {
          await book.add(who, target);
        }
        const results = `commits/${sha}/status`;
        api.set(results, { statuses: [{ id: 1, context: "test", state: "failure" }] });
        const fetchNow = fetch;
        vi.stubGlobal("fetch", async (request: string) => {
          const response = await fetchNow(request);
          if (pause !== "receipt" && new URL(request).pathname.endsWith(results)) {
            vi.stubGlobal("fetch", fetchNow);
            await wait();
          }
          return response;
        });
        const pending = pause === "add" ? book.add(who, target) : book.onJob();
        await Promise.race([
          entered.promise,
          pending.then(() => {
            throw new Error("watch finished before reaching the delay");
          }),
        ]);
        await book.remove(who);
        now += offset;
        api.set(results, { statuses: [{ id: 2, context: "test", state: "pending" }] });
        await book.add(who, target);
        if (duplicate) {
          await book.add(who, target);
        }
        resume.resolve();
        await pending;
        expect(heard).toHaveLength(pause === "receipt" ? 1 : 0);
        expect(book.list(who)).toMatchObject([{ createdAt: now }]);
        api.set(results, { statuses: [{ id: 3, context: "test", state: "success" }] });
        expect(await open().onJob()).toBeUndefined();
        expect(heard.at(-1)).toContain(`checks:${sha}:3`);
        expect(open().list(who)).toEqual([]);
      },
    ),
  );
});

const entry = fc.record({
  review: fc.boolean(),
  inline: fc.boolean(),
  role: fc.constantFrom("MEMBER", "OWNER", "COLLABORATOR", "BOT", "NONE", "CONTRIBUTOR"),
  marked: fc.boolean(),
  hook: fc.constantFrom("missed", "direct", "repeated", "backwards"),
});

it("missed and replayed hooks plus the next look yield one wake per eligible comment or review", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(entry), fc.boolean(), async (entries, merge) => {
      vi.spyOn(Date, "now").mockReturnValue(epoch + 111);
      const heard: Array<string> = [];
      const prefix = `github:https://github.com/${repo}/pull/7:`;
      const { api, open } = github(async (_who, key) => {
        heard.push(key);
      });
      const book = open();
      await book.add("amy", { repo, number: 7 });
      const expected = [];
      const comments = [];
      const reviews = [];
      const inlineComments = [];
      for (const [index, event] of entries.entries()) {
        const id = index + 1;
        const at = new Date(epoch + index * 1000).toISOString();
        const comment = {
          id,
          created_at: at,
          author_association: event.role === "BOT" ? "NONE" : event.role,
          user: { login: "dev", type: event.role === "BOT" ? "Bot" : "User" },
          body: event.marked ? "Done.\n<!-- cloud-agent -->" : "Check the colour",
        };
        const notices = [];
        if (event.review) {
          const review = { ...comment, state: "approved", submitted_at: at };
          reviews.push({ ...review, state: "APPROVED" });
          notices.push(
            readGitHubDelivery("pull_request_review", {
              action: "submitted",
              pull_request: pull,
              review,
            }),
          );
          if (event.inline) {
            const line = { ...comment, id: id + entries.length, pull_request_review_id: id };
            inlineComments.push(line);
            notices.push(
              readGitHubDelivery("pull_request_review_comment", {
                action: "created",
                pull_request: pull,
                comment: line,
              }),
            );
          }
        } else {
          comments.push(comment);
          notices.push(readGitHubDelivery("issue_comment", { action: "created", issue, comment }));
        }
        if (!event.marked && event.role !== "NONE" && event.role !== "CONTRIBUTOR") {
          expected.push(`${prefix}${event.review ? "review" : "comment"}:${id}`);
        }
        if (event.hook === "backwards") {
          notices.reverse();
        }
        for (const news of notices) {
          if (news && event.hook !== "missed") {
            await book.tell(repo, news);
            if (event.hook === "repeated") {
              await book.tell(repo, news);
            }
          }
        }
      }
      api.set("issues/7/comments", comments);
      api.set("pulls/7/reviews", reviews);
      api.set("pulls/7/comments", inlineComments);
      await open().onJob();
      await open().onJob();
      expect(heard.sort()).toEqual(expected.sort());
      const closed = new Date(epoch + 600_000).toISOString();
      api.set("pulls/7", { ...pull, state: "closed", merged: merge, closed_at: closed });
      expect(await open().onJob()).toBeUndefined();
      expect(heard).toEqual([...expected, `${prefix}closed:${closed}`]);
      expect(open().list("amy")).toEqual([]);
    }),
  );
});

it("a late alarm can end a checkless commit only after the grace period and while Actions isn't waiting", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          elapsed: fc.oneof(
            fc.constantFrom(-1, 599_999, 600_000, 600_001),
            fc.integer({ min: 0, max: 3_600_000 }),
          ),
          waiting: fc.boolean(),
        }),
      ),
      async (looks) => {
        let now = epoch;
        vi.spyOn(Date, "now").mockImplementation(() => now);
        const heard: Array<string> = [];
        const { api, open } = github(async (_who, key) => {
          heard.push(key);
        });
        await open().add("amy", { repo, ref: "main" });
        let ended = false;
        for (const { elapsed, waiting } of [...looks, { elapsed: 600_000, waiting: false }]) {
          now = epoch + elapsed;
          api.set(`commits/${sha}/check-suites`, {
            check_suites: [
              { app: { slug: "build" }, status: "queued", latest_check_runs_count: 0 },
              {
                app: { slug: "github-actions" },
                status: waiting ? "queued" : "completed",
                latest_check_runs_count: 0,
              },
            ],
          });
          ended ||= elapsed >= 600_000 && !waiting;
          const reschedule = await open().onJob();
          expect(reschedule === undefined).toBe(ended);
          expect(heard).toEqual(
            ended ? [`github:https://github.com/${repo}/commit/${sha}:none:${sha}`] : [],
          );
        }
      },
    ),
  );
});

it("the first failing check wakes both watches; finishing and rerunning ends only the commit", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.constantFrom("success", "neutral", "skipped", "failure", "cancelled", "timed_out"),
        { minLength: 1, maxLength: 5 },
      ),
      fc.constantFrom("success", "failure", "error"),
      async (outcomes, status) => {
        const heard: Array<string> = [];
        const { api, open } = github(async (who, _key, text) => {
          heard.push(
            `${who}:${text.startsWith("https://github.com/orchard/tools/pull/") ? "pull" : "commit"}:${text.includes("no longer watching") ? "end" : "keep"}`,
          );
        });
        await open().add("amy", { repo, number: 7 });
        await open().add("ben", { repo, ref: "main" });
        const statuses = `commits/${sha}/status`;
        api.set(statuses, { statuses: [{ id: 8, context: "deploy", state: "pending" }] });
        const suite = { kind: "checks", sha } as const;
        const runs = [];
        let failed = false;
        for (const [index, result] of outcomes.entries()) {
          runs.push({
            id: index + 1,
            name: `suite-${index}`,
            status: "completed",
            conclusion: result,
          });
          api.set(`commits/${sha}/check-runs`, { check_runs: runs });
          failed ||= ["failure", "cancelled", "timed_out"].includes(result);
          await open().tell(repo, suite);
          expect(heard).toEqual(failed ? ["amy:pull:keep", "ben:commit:keep"] : []);
        }
        heard.length = 0;
        api.set(statuses, { statuses: [{ id: 9, context: "deploy", state: status }] });
        await open().tell(repo, suite);
        await open().tell(repo, suite);
        expect(heard).toEqual(["amy:pull:keep", "ben:commit:end"]);
        heard.length = 0;
        api.set(statuses, { statuses: [{ id: 10, context: "deploy", state: "success" }] });
        await open().onJob();
        expect(heard).toEqual(["amy:pull:keep"]);
        expect(open().list("amy")).toHaveLength(1);
        expect(open().list("ben")).toEqual([]);
      },
    ),
  );
});
