import { expect, it, vi, afterEach } from "vite-plus/test";
import { LandingBook } from "../src/landing.ts";
import { Landings } from "../src/landings.ts";
import { GitHubWatches } from "../src/github-watches.ts";
import { WEBHOOK_EVENTS } from "../src/github-watch.ts";
import { nodeSql } from "./node-sql.ts";
vi.mock("agents/lifecycle", () => ({ LifecycleCapability: class {} }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const repo = "ada/tools";
const sha = "3".repeat(40);

it("asks about each due branch once while thirty agents finish together", async () => {
  let calls = 0;
  const book = new LandingBook(
    nodeSql(),
    () => async (path) => {
      calls++;
      if (path === `/repos/${repo}`) {
        return Response.json({ default_branch: "main" });
      }
      if (path.endsWith("/branches/release")) {
        return new Response(null, { status: 404 });
      }
      if (path.includes("/pulls?")) {
        return Response.json([]);
      }
      return Response.json({ status: "behind" });
    },
    () => false,
  );
  const landings = new Landings(book);
  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      landings.report(`agent${i}`, [
        { repo, branch: `branch${i}`, head: i.toString(16).padStart(40, "0"), pushed: true },
      ]),
    ),
  );
  expect(book.all().size).toBe(30);
  expect(calls).toBeLessThanOrEqual(64);
});

it("keeps the watch until a later build arrives, or says that only skips appeared", async () => {
  let now = 1;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const runs = [{ id: 1, status: "completed", conclusion: "skipped", name: "private" }];
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/hooks")) {
      return Response.json({ id: 1 });
    }
    if (path.endsWith("/hooks/1")) {
      return Response.json({ events: WEBHOOK_EVENTS });
    }
    if (path.endsWith("/check-runs")) {
      return Response.json({ check_runs: runs });
    }
    if (path.endsWith("/check-suites")) {
      return Response.json({ check_suites: [] });
    }
    if (path.endsWith("/status")) {
      return Response.json({ statuses: [] });
    }
    return Response.json({ sha });
  });
  const heard: Array<string> = [];
  const watches = new GitHubWatches(
    nodeSql(),
    () => "token",
    () => "https://test.test/hook",
    async () => {},
    async (_who, _id, text) => {
      heard.push(text);
    },
  );
  expect(await watches.add("one", { repo, ref: sha })).toContain("1 skipped");
  expect(watches.addresses().size).toBe(1);
  now += 60_000;
  runs.push({ id: 2, status: "completed", conclusion: "success", name: "Workers Builds" });
  await watches.tell(repo, { kind: "checks", sha });
  expect(heard[0]).toContain("1 passed, 1 skipped");
  expect(watches.addresses().size).toBe(0);
  runs.pop();
  await watches.add("one", { repo, ref: sha });
  now += 600_000;
  await watches.onJob();
  expect(heard[1]).toContain("1 skipped");
  expect(watches.addresses().size).toBe(0);
});

it("names the GitHub limit and reset instead of misdiagnosing a missing permission", async () => {
  const watches = new GitHubWatches(
    nodeSql(),
    () => "token",
    () => "https://test.test/hook",
    async () => {},
    async () => {},
  );
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(null, {
        status: 403,
        headers: {
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": "1798697769",
          "X-RateLimit-Resource": "core",
        },
      }),
  );
  await expect(watches.add("one", { repo, ref: sha })).rejects.toThrow(/core.*2026-12-31T06:16:09/);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
  await expect(watches.add("one", { repo, ref: sha })).rejects.toThrow("GitHub answered 403");
});
