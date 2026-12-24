import type { JobOutcome } from "./job";

// agent-default (not a user rule): 2026-12-23 — allowance for starting a container and fetching results.
const GRACE_MS = 15 * 60_000;
// agent-default (not a user rule): 2026-12-24 — same allowance, reminder and failed-read policy as the KB watchdog.
const LATE_MS = 30 * 60_000;
const REMIND_MS = 6 * 60 * 60_000;
const READ_FAILURES = 3;

export function deadline(run: { startedAt: number; spec: { maxMinutes: number } }): number {
  return run.startedAt + run.spec.maxMinutes * 60_000 + GRACE_MS;
}

export type Finished = {
  id: string;
  outcome: JobOutcome;
  endedAt: number;
  exitCode: number | null;
};

export type JobRead = {
  enabled: boolean;
  nextRunAt?: number;
  runningUntil?: number;
  lostThrough?: number;
  runs: Array<Finished>;
};

export type Cursor = { since: number; after?: string };
export type JobWatch = Cursor & {
  checkedAt?: number;
  problem?: string;
  remindedAt?: number;
  unreadable?: { count: number; remindedAt?: number };
};

function failed(run: Finished): boolean {
  return run.outcome !== "done" && run.outcome !== "stopped" && run.outcome !== "deferred";
}

/** Runs arrive in completion order, with the cursor and newest result even if they succeeded. */
export function watchReport({ runs, ...status }: JobRead, cursor: Cursor) {
  const anchor = runs.findIndex((run) => run.id === cursor.after);
  const gap =
    cursor.after === undefined
      ? status.lostThrough !== undefined && status.lostThrough >= cursor.since
      : anchor < 0;
  const failures = runs.filter(
    (run, i) => failed(run) && (anchor < 0 ? run.endedAt >= cursor.since : i > anchor),
  );
  const last = runs.at(-1);
  return { ...status, gap, failures, last };
}

type Report = ReturnType<typeof watchReport>;

function describe(name: string, run: Finished): string {
  const code = run.exitCode;
  let detail = code === null ? "" : ` (exit ${code})`;
  if ((name === "kb-build" || name === "kb-curate") && run.outcome === "failed") {
    if (code === 77) {
      detail += ": cloud ChatGPT sign-in rejected. Check the cloud login, not the Mac’s.";
    }
    if (code === 75) {
      detail += ": check the cloud gateway and ChatGPT access before signing in again.";
    }
  }
  return `${name} run ${run.id} ${run.outcome}${detail}`;
}

function current(name: string, report: Report, now: number): string | undefined {
  if (!report.enabled) {
    return `${name} is disabled`;
  }
  if (report.runningUntil !== undefined) {
    if (now > report.runningUntil) {
      return `${name} is still running past its deadline`;
    }
  } else if (report.nextRunAt === undefined) {
    return `${name} has no next start`;
  } else if (now - report.nextRunAt > LATE_MS) {
    return `${name} is late. It was due at ${new Date(report.nextRunAt).toISOString()}`;
  }
  if (report.last !== undefined && failed(report.last)) {
    return describe(name, report.last);
  }
  return undefined;
}

// agent-default (not a user rule): 2026-12-24 — Lifecycle dispatches one job at a time. Bound each external step.
const TIMEOUT_MS = 10_000;

async function bounded<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Job watch timed out"));
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([work(controller.signal), expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/** A complete check has read the job and delivered all outstanding notices. */
export async function checkJob({
  name,
  watch,
  now,
  read,
  save,
  deliver,
}: {
  name: string;
  watch: JobWatch;
  now: number;
  read: (cursor: Cursor) => Promise<Report | undefined>;
  save: (state: JobWatch, notices: Set<string>) => void;
  deliver: (signal: AbortSignal) => Promise<void>;
}): Promise<boolean> {
  let report;
  try {
    report = await bounded(() => read({ since: watch.since, after: watch.after }));
  } catch {
    report = "unknown" as const;
  }
  const notices = observe(name, watch, now, report);
  save(watch, notices);
  try {
    await bounded(deliver);
  } catch {
    return false;
  }
  return report !== "unknown";
}

function observe(
  name: string,
  watch: JobWatch,
  now: number,
  report: Report | "unknown" | undefined,
): Set<string> {
  const notices = new Set<string>();
  if (report === "unknown") {
    const issue = (watch.unreadable ??= { count: 0 });
    issue.count++;
    if (
      issue.count >= READ_FAILURES &&
      (issue.remindedAt === undefined || now - issue.remindedAt >= REMIND_MS)
    ) {
      issue.remindedAt = now;
      notices.add(`Cloud watchdog cannot check ${name}. The last known result may be out of date.`);
    }
    return notices;
  }
  delete watch.unreadable;
  if (report !== undefined) {
    if (report.gap) {
      notices.add(
        `${name}: history gap. Some results may have been removed since the previous check.`,
      );
    }
    for (const run of report.failures) {
      notices.add(describe(name, run));
    }
    watch.after = report.last?.id;
    watch.since = Math.max(watch.since, report.last?.endedAt ?? 0, (report.lostThrough ?? -1) + 1);
  }
  const problem = report === undefined ? `${name} is missing` : current(name, report, now);
  if (
    problem !== undefined &&
    (watch.problem !== problem ||
      watch.remindedAt === undefined ||
      now - watch.remindedAt >= REMIND_MS)
  ) {
    notices.add(problem);
    watch.remindedAt = now;
  }
  watch.problem = problem;
  watch.checkedAt = now;
  return notices;
}
