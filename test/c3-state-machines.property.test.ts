import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  ARCHIVE_SETTLED_MS,
  BACKUPS_KEPT_MS,
  backupRetentionPhase,
  HELPER_BACKUPS_KEPT_MS,
  helpersWithOldBackups,
  withEarlierBackups,
  withOldBackups,
} from "../src/agent-rows.ts";
import { WEBHOOK_EVENTS } from "../src/github-watch.ts";
import { GitHubWatches } from "../src/github-watches.ts";
import { jobWatchHealthOf, observeJobWatch, watchReport } from "../src/job-watch.ts";
import type { JobWatch } from "../src/job-watch.ts";
import {
  applyLandingPollFailure,
  applyLandingPollResult,
  initialLandingPollState,
  invalidateLandingOnPullClose,
  landingDueAt,
  landingOf,
  readLandingPollState,
  recheckUnpushedState,
} from "../src/landing.ts";
import { decideRunnerWatchWake } from "../src/runner-watches.ts";
import {
  beginScheduleDelivery,
  INITIAL_SCHEDULE_RUN,
  isScheduleInProgress,
  loseScheduleRun,
  readScheduleRun,
  requestScheduleRun,
  startScheduleRun,
} from "../src/schedule.ts";
import { nodeSql } from "./node-sql.ts";
import { fc } from "./property.ts";

const queued = vi.hoisted(() => new Set<string>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycleServices = {
      jobs: {
        push: async ({ id }: { id: string }) => void queued.add(id),
        get: (id: string) => (queued.has(id) ? id : undefined),
        cancel: async (id: string) => void queued.delete(id),
      },
    };
  },
}));

afterEach(() => {
  queued.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ScheduleRunState lazy migration and transitions", () => {
  it("lazily migrates legacy orthogonal fields into explicit discriminated states", () => {
    expect(readScheduleRun({ id: "s1", nextAt: 1000 })).toEqual(INITIAL_SCHEDULE_RUN);
    expect(readScheduleRun({ id: "s1", nextAt: 1000, requested: true })).toEqual({
      kind: "idle",
      requested: { id: "1000", resumeAt: 1000 },
    });
    expect(readScheduleRun({ id: "s1", nextAt: 1000, startedAt: 900 })).toEqual({
      kind: "running",
      startedAt: 900,
      scriptId: "s1",
      lost: 0,
    });
    expect(readScheduleRun({ id: "s1", nextAt: 1000, lost: 2 })).toEqual({
      kind: "retry_lost",
      lost: 2,
    });
    expect(
      readScheduleRun({
        id: "s1",
        nextAt: 1000,
        startedAt: 900,
        delivery: { end: { exitCode: 0, output: "hi", errors: "" } },
      }),
    ).toEqual({
      kind: "delivering",
      startedAt: 900,
      end: { exitCode: 0, output: "hi", errors: "" },
    });
  });

  it("enforces lost retry bounds and delivery handoff cleanly", () => {
    const req = requestScheduleRun({ id: "m1", resumeAt: 5000 });
    expect(isScheduleInProgress(req)).toBe(true);
    const run1 = startScheduleRun(req, 1000, "s1.a");
    const lost1 = loseScheduleRun(run1, 1, 3);
    expect(lost1).toEqual({
      kind: "retry",
      run: { kind: "retry_lost", lost: 1, requested: { id: "m1", resumeAt: 5000 } },
    });
    if (lost1.kind !== "retry") {
      throw new Error("expected retry");
    }
    const run2 = startScheduleRun(lost1.run, 2000, "s1.b");
    expect(loseScheduleRun(run2, 2, 3)).toEqual({ kind: "exhausted" });
    expect(beginScheduleDelivery(run2)).toEqual({
      kind: "delivering",
      startedAt: 2000,
      requested: { id: "m1", resumeAt: 5000 },
    });
  });
});

describe("JobWatchHealth explicit state", () => {
  it("preserves prior incident across unreadable reads and restores incident without re-alerting", () => {
    const t0 = 1_000_000;
    const base: JobWatch = { since: t0 };
    const report = watchReport({ enabled: false, runs: [] }, { since: t0 });
    const first = observeJobWatch("nightly", base, t0 + 1000, report);
    expect(first.next.health).toEqual({
      kind: "incident",
      problem: "nightly is disabled",
      remindedAt: t0 + 1000,
    });
    expect([...first.notices]).toEqual(["nightly is disabled"]);

    const unreadable = observeJobWatch("nightly", first.next, t0 + 2000, "unknown");
    expect(unreadable.next.health).toEqual({
      kind: "unreadable",
      count: 1,
      prior: { problem: "nightly is disabled", remindedAt: t0 + 1000 },
    });
    expect(unreadable.notices.size).toBe(0);

    // Readable again with same incident: no duplicate alert before REMIND_MS.
    const back = observeJobWatch("nightly", unreadable.next, t0 + 3000, report);
    expect(back.next.health).toEqual({
      kind: "incident",
      problem: "nightly is disabled",
      remindedAt: t0 + 1000,
    });
    expect(back.notices.size).toBe(0);

    // Legacy JobWatch without `health` projects identically.
    expect(
      jobWatchHealthOf({
        since: t0,
        problem: "nightly is disabled",
        remindedAt: t0 + 1000,
        unreadable: { count: 2 },
      }),
    ).toEqual({
      kind: "unreadable",
      count: 2,
      prior: { problem: "nightly is disabled", remindedAt: t0 + 1000 },
    });
  });
});

describe("GitHubWatches explicit 3-kind subjects and hook cleanup", () => {
  it("lazily migrates legacy github_watches rows without kind column and cleans orphaned hooks on retry", async () => {
    const sql = nodeSql();
    sql.exec(`CREATE TABLE github_watches (
      agent_id TEXT NOT NULL, url TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER, sha TEXT,
      created_at INTEGER NOT NULL, PRIMARY KEY (agent_id, url))`);
    sql.exec(
      "INSERT INTO github_watches VALUES (?, ?, ?, ?, ?, ?)",
      "a1",
      "https://github.com/ada/app/pull/7",
      "ada/app",
      7,
      null,
      100,
    );
    sql.exec(
      "INSERT INTO github_watches VALUES (?, ?, ?, ?, ?, ?)",
      "a1",
      "https://github.com/ada/app/issues/8",
      "ada/app",
      8,
      null,
      101,
    );
    sql.exec(
      "INSERT INTO github_watches VALUES (?, ?, ?, ?, ?, ?)",
      "a1",
      "https://github.com/ada/app/commit/abc1234",
      "ada/app",
      null,
      "abc1234",
      102,
    );

    let failDelete = true;
    const deletedHooks: Array<string> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (init?.method === "DELETE") {
        if (failDelete) {
          return new Response("upstream error", { status: 500 });
        }
        deletedHooks.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/hooks")) {
        return Response.json({ id: 99 });
      }
      if (url.pathname.endsWith("/hooks/99")) {
        return Response.json({ events: WEBHOOK_EVENTS });
      }
      return Response.json({});
    });

    const watches = new GitHubWatches(
      sql,
      () => "token",
      () => "https://example.org/hook",
      async () => {},
      async () => {},
    );
    sql.exec("INSERT INTO github_hooks VALUES ('ada/app', 99, 'sec')");

    expect(watches.list("a1").map((w) => w.kind)).toEqual(["pull", "issue", "commit"]);

    // Removing all watches while GitHub DELETE fails does not throw and schedules cleanup.
    await watches.remove("a1");
    expect(watches.list("a1")).toEqual([]);
    expect(watches.hook(99)).toBeDefined();
    expect(queued.has("look")).toBe(true);

    // First look still fails DELETE -> stays scheduled.
    expect(await watches.onJob()).toEqual({ rescheduleAt: expect.any(Number) });
    expect(watches.hook(99)).toBeDefined();

    // Once GitHub recovers, onJob sweeps the orphaned hook and stops rescheduling.
    failDelete = false;
    expect(await watches.onJob()).toBeUndefined();
    expect(deletedHooks).toEqual(["/repos/ada/app/hooks/99"]);
    expect(watches.hook(99)).toBeUndefined();
  });
});

describe("LandingPollState lattice", () => {
  it("distinguishes new push, webhook invalidation, and failed unpushed poll explicitly", () => {
    const newPush = initialLandingPollState(true);
    expect(newPush).toEqual({ kind: "awaiting_check" });
    expect(landingOf("a/b", "feat", newPush)).toBeUndefined();
    expect(landingDueAt(newPush, 1000)).toBe(1000);

    const open = applyLandingPollResult({ stage: "open", pull: 12, over: false }, 2000);
    expect(open).toEqual({ kind: "known", stage: "open", pull: 12, over: false, checkedAt: 2000 });

    const invalidated = invalidateLandingOnPullClose(open, 12);
    expect(invalidated).toEqual({ kind: "invalidated", pull: 12 });
    expect(landingOf("a/b", "feat", invalidated!)).toBeUndefined();
    expect(landingDueAt(invalidated!, 1000)).toBe(1000);

    const unpushed = initialLandingPollState(false);
    expect(unpushed).toEqual({ kind: "unpushed_unchecked" });
    expect(landingOf("a/b", "feat", unpushed)?.stage).toBe("unpushed");

    const failed = applyLandingPollFailure(unpushed, false, 3000);
    expect(failed).toEqual({
      next: { kind: "unpushed_retrying", checkedAt: 3000 },
      changedVisibility: true,
    });
    expect(landingOf("a/b", "feat", failed.next)).toBeUndefined();
    expect(landingDueAt(failed.next, 1000)).toBeGreaterThan(3000);

    // Re-reporting an unpushed retrying branch makes it due immediately while keeping it hidden.
    const rechecked = recheckUnpushedState(failed.next);
    expect(rechecked).toEqual({ kind: "unpushed_retrying" });
    expect(landingDueAt(rechecked, 1000)).toBe(1000);
    expect(landingOf("a/b", "feat", rechecked)).toBeUndefined();

    // Legacy rows without poll_state migrate cleanly.
    expect(
      readLandingPollState({ pushed: 1, stage: null, pull: null, over: 0, checked_at: null }),
    ).toEqual({ kind: "awaiting_check" });
    expect(
      readLandingPollState({ pushed: 1, stage: null, pull: 12, over: 0, checked_at: null }),
    ).toEqual({ kind: "invalidated", pull: 12 });
    expect(
      readLandingPollState({ pushed: 0, stage: null, pull: null, over: 0, checked_at: 3000 }),
    ).toEqual({ kind: "unpushed_retrying", checkedAt: 3000 });
  });
});

describe("RunnerWatchWakeDecision", () => {
  it("distinguishes missing, offline, cancelled-during-probe, and delivery", () => {
    const row = { id: "w1", agent_id: "a1", runner: "mac", message: "run tests" };
    expect(decideRunnerWatchWake(undefined, true, row)).toEqual({
      kind: "skip",
      reason: "missing",
    });
    expect(decideRunnerWatchWake(row, false, row)).toEqual({ kind: "skip", reason: "offline" });
    expect(decideRunnerWatchWake(row, true, undefined)).toEqual({
      kind: "skip",
      reason: "cancelled",
    });
    expect(decideRunnerWatchWake(row, true, { ...row, id: "w2" })).toEqual({
      kind: "skip",
      reason: "cancelled",
    });
    expect(decideRunnerWatchWake(row, true, { ...row, message: "updated" })).toEqual({
      kind: "deliver",
      id: "w1",
      agentId: "a1",
      runner: "mac",
      text: "Runner mac is online and its helper answers.\nupdated",
    });
  });
});

describe("BackupRetentionPhase matches SQL retention selectors", () => {
  it("agrees with withOldBackups, withEarlierBackups, and helpersWithOldBackups across arbitrary clocks", async () => {
    const HOUR = 3_600_000;
    const NOW = 1000 * HOUR;
    const tsArb = fc.option(fc.integer({ min: NOW - 15 * 24 * HOUR, max: NOW }), { nil: null });

    await fc.assert(
      fc.property(
        fc.boolean(),
        tsArb,
        tsArb,
        tsArb,
        tsArb,
        fc.boolean(),
        (isHelper, archivedAt, updatedAt, deletedAt, thinnedAt, waiting) => {
          const sql = nodeSql();
          sql.exec(
            `CREATE TABLE agents (
              id TEXT, owner TEXT, parent_id TEXT, archived_at INTEGER, updated_at INTEGER,
              backups_deleted_at INTEGER, backups_thinned_at INTEGER
            )`,
          );
          sql.exec(
            "INSERT INTO agents VALUES ('a1', 'ada', ?, ?, ?, ?, ?)",
            isHelper ? "root" : null,
            archivedAt,
            updatedAt,
            deletedAt,
            thinnedAt,
          );
          const agents = new Map([
            [
              "a1",
              {
                status: waiting ? ("running" as const) : ("idle" as const),
                pendingApprovals: 0,
              },
            ],
          ]);

          const oldArchived = withOldBackups(sql, "ada", NOW).includes("a1");
          const oldHelper = helpersWithOldBackups(sql, "ada", agents, NOW).includes("a1");
          const earlier = withEarlierBackups(sql, "ada", NOW).includes("a1");

          const phase = backupRetentionPhase(
            { isHelper, archivedAt, updatedAt, deletedAt, thinnedAt, waiting },
            NOW,
          );

          expect(oldHelper).toBe(phase.kind === "due_delete" && phase.reason === "helper_quiet");
          if (!oldHelper) {
            expect(oldArchived).toBe(phase.kind === "due_delete" && phase.reason === "archived");
            expect(earlier).toBe(
              phase.kind === "due_thin" ||
                (phase.kind === "due_delete" &&
                  archivedAt !== null &&
                  archivedAt < NOW - ARCHIVE_SETTLED_MS &&
                  (thinnedAt === null || thinnedAt < archivedAt)),
            );
          }
          expect(BACKUPS_KEPT_MS).toBeGreaterThan(HELPER_BACKUPS_KEPT_MS);
          expect(HELPER_BACKUPS_KEPT_MS).toBeGreaterThan(ARCHIVE_SETTLED_MS);
        },
      ),
      { numRuns: 200 },
    );
  });
});
