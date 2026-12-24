import { describe, expect, it, vi } from "vite-plus/test";
import { checkJob, deadline, watchReport } from "../src/job-watch";
import type { JobWatch, JobRead, Finished } from "../src/job-watch";

const start = Date.parse("2026-12-24T01:00:00Z");
const minute = 60_000;
const hung = () => new Promise<never>(() => {});
const finish = (i: number, outcome: Finished["outcome"], code?: number): Finished => ({
  id: `run-${i}`,
  endedAt: start + i,
  outcome,
  exitCode: code ?? null,
});

function laptopOff(name = "example") {
  let now = start;
  let watch: JobWatch = { since: start };
  let stored = structuredClone(watch);
  let deliver = true;
  const messages: Array<string> = [];
  const pending = new Set<string>();
  const read = (runs: Array<Finished>, options: Partial<JobRead> = {}) => ({
    enabled: true,
    nextRunAt: now + 60 * minute,
    runs,
    ...options,
  });
  return {
    advance(minutes: number) {
      now += minutes * minute;
    },
    available(value: boolean) {
      deliver = value;
    },
    restart() {
      watch = structuredClone(stored);
    },
    get state() {
      return stored;
    },
    messages,
    pending,
    read,
    check(result: JobRead | "missing" | "unknown") {
      return checkJob({
        name,
        watch,
        now,
        read: async (cursor) => {
          if (result === "unknown") {
            throw new Error("sensitive response body");
          }
          return result === "missing" ? undefined : watchReport(result, cursor);
        },
        save: (next, notices) => {
          stored = structuredClone(next);
          watch = next;
          for (const notice of notices) {
            pending.add(notice);
          }
        },
        deliver: async () => {
          if (pending.size === 0) {
            return;
          }
          if (!deliver) {
            throw new Error("sensitive Slack response");
          }
          messages.push([...pending].join("\n"));
          pending.clear();
        },
      });
    },
  };
}

describe("cloud job watches", () => {
  it("covers the time between enrolment and the first check, including more than 20 completions", async () => {
    const w = laptopOff();
    const runs = [
      finish(-1, "failed"),
      finish(1, "lost"),
      finish(2, "timed out"),
      finish(3, "stopped"),
      ...Array.from({ length: 27 }, (_, i) => finish(i + 4, "done")),
    ];
    w.advance(10);
    expect(await w.check(w.read(runs))).toBe(true);
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0]).toContain("run-1 lost");
    expect(w.messages[0]).toContain("run-2 timed out");
    expect(w.messages[0]).not.toContain("run--1");
    expect(w.messages[0]).not.toContain("stopped");
    w.restart();
    await w.check(w.read(runs));
    expect(w.messages).toHaveLength(1);
    await w.check(w.read([...runs, finish(31, "over budget")]));
    expect(w.messages[1]).toContain("run-31 over budget");
    expect(w.messages[1]).not.toContain("run-2");
  });

  it("waits for deferred jobs but reports a missing or missed retry and earlier failures", async () => {
    const w = laptopOff("kb-build");
    const runs = [finish(1, "failed", 77), finish(2, "deferred", 79)];
    const waiting = w.read(runs, { nextRunAt: start + 82 * minute });
    await w.check(waiting);
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0]).toContain("run-1 failed");
    expect(w.messages[0]).not.toContain("run-2");
    expect(w.state.problem).toBeUndefined();
    w.restart();
    w.advance(81);
    await w.check(waiting);
    expect(w.messages).toHaveLength(1);
    w.advance(32);
    await w.check(waiting);
    expect(w.messages[1]).toContain("late");
    await w.check(w.read(runs, { nextRunAt: undefined }));
    expect(w.messages[2]).toContain("no next start");
  });

  it("saves the notice before sending, even if the job recovers while delivery is down", async () => {
    const w = laptopOff("kb-build");
    w.available(false);
    expect(await w.check(w.read([finish(1, "failed", 77)]))).toBe(false);
    expect([...w.pending].join(" ")).toContain("sign-in");
    w.restart();
    w.available(true);
    expect(await w.check(w.read([finish(1, "failed", 77), finish(2, "done")]))).toBe(true);
    expect(w.pending.size).toBe(0);
    expect(w.messages).toHaveLength(1);
    w.restart();
    await w.check(w.read([finish(1, "failed", 77), finish(2, "done"), finish(3, "failed", 75)]));
    expect(w.messages[1]).toContain("gateway");
    expect(w.messages[1]).not.toContain("rejected");
    expect(w.messages.join(" ")).not.toContain("sensitive");
  });

  it("still observes brief incidents and does not pile up reminders while Slack is down", async () => {
    const w = laptopOff();
    w.available(false);
    expect(await w.check("missing")).toBe(false);
    w.restart();
    w.advance(10);
    expect(await w.check(w.read([], { enabled: false }))).toBe(false);
    expect(w.state.problem).toContain("disabled");
    w.advance(360);
    await w.check(w.read([], { enabled: false }));
    w.restart();
    await w.check(w.read([finish(7, "lost"), finish(8, "done")]));
    expect(w.state.problem).toBeUndefined();
    expect(w.state.after).toBe("run-8");
    w.available(true);
    expect(await w.check(w.read([finish(8, "done")]))).toBe(true);
    const alerts = w.messages.join("\n");
    for (const what of ["missing", "disabled", "run-7 lost"]) {
      expect(alerts.split(what)).toHaveLength(2);
    }
  });

  it("keeps a missing or disabled incident until recovery and distinguishes a gap after recreation", async () => {
    const w = laptopOff();
    await w.check(w.read([finish(1, "done")]));
    await w.check("missing");
    await w.check("missing");
    expect(w.messages).toHaveLength(1);
    expect(w.messages[0]).toContain("example is missing");
    await w.check(w.read([finish(2, "done")], { enabled: false }));
    expect(w.messages[1]).toContain("disabled");
    expect(w.messages[1]).toContain("history gap");
    await w.check(w.read([finish(2, "done")]));
    await w.check(w.read([finish(2, "done")], { enabled: false }));
    expect(w.messages[2]).toContain("disabled");
  });

  it("reports a lost empty baseline and current failures but not older pre-enrolment failures", async () => {
    const w = laptopOff();
    await w.check(w.read([finish(-2, "failed", 77), finish(-1, "failed", 77)]));
    expect(w.messages[0]).toContain("run--1 failed");
    expect(w.messages[0]).not.toMatch(/sign-in|run--2/);
    const empty = laptopOff();
    await empty.check(empty.read([]));
    empty.advance(60);
    await empty.check(empty.read([finish(9, "done")], { lostThrough: start + 7 }));
    expect(empty.messages[0]).toContain("history gap");
  });

  it("does not mistake unavailable reads for recovery, including across restarts", async () => {
    const w = laptopOff();
    const broken = w.read([finish(1, "failed", 2)], { nextRunAt: start + 24 * 60 * minute });
    await w.check(broken);
    for (let i = 0; i < 3; i++) {
      w.advance(10);
      w.restart();
      expect(await w.check("unknown")).toBe(false);
      expect(w.messages).toHaveLength(i === 2 ? 2 : 1);
    }
    expect(w.messages[1]).toContain("cannot check");
    expect(w.messages[1]).not.toContain("sensitive");
    await w.check(broken);
    expect(w.messages).toHaveLength(2);
    w.advance(360);
    await w.check(broken);
    expect(w.messages[2]).toContain("run-1 failed");
  });

  it("releases the alarm queue when either a read or delivery hangs", async () => {
    vi.useFakeTimers();
    try {
      const watch: JobWatch = { since: start };
      const save = vi.fn();
      const read = checkJob({
        name: "example",
        watch,
        now: start,
        read: hung,
        save,
        deliver: async () => {},
      });
      await vi.runAllTimersAsync();
      expect(await read).toBe(false);
      expect(watch.unreadable?.count).toBe(1);
      let attempt: AbortSignal | undefined;
      const send = checkJob({
        name: "example",
        watch,
        now: start,
        read: async () => undefined,
        save,
        deliver: (signal) => {
          attempt = signal;
          return hung();
        },
      });
      await vi.runAllTimersAsync();
      expect(await send).toBe(false);
      expect(attempt?.aborted).toBe(true);
      expect(save).toHaveBeenLastCalledWith(watch, new Set(["example is missing"]));
      expect(watch.unreadable).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the running command’s limit and grace, then distinguishes late and absent schedules", async () => {
    const w = laptopOff();
    const running = { id: "active", startedAt: start, spec: { maxMinutes: 75 } };
    const due = start + 10 * minute;
    const active = w.read([], { nextRunAt: due, runningUntil: deadline(running) });
    w.advance(89);
    await w.check(active);
    expect(w.messages).toEqual([]);
    w.advance(2);
    await w.check(active);
    expect(w.messages[0]).toContain("still running");
    await w.check(w.read([], { nextRunAt: due }));
    expect(w.messages[1]).toContain("late");
    await w.check(w.read([], { nextRunAt: undefined }));
    expect(w.messages[2]).toContain("no next start");
  });
});
