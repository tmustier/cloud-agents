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

export type JobWatchHealth =
  | { readonly kind: "healthy" }
  | { readonly kind: "incident"; readonly problem: string; readonly remindedAt: number }
  | {
      readonly kind: "unreadable";
      readonly count: number;
      readonly remindedAt?: number;
      readonly prior?: { readonly problem: string; readonly remindedAt: number };
    };

export type JobWatch = Cursor & {
  checkedAt?: number;
  problem?: string;
  remindedAt?: number;
  unreadable?: { count: number; remindedAt?: number };
  health?: JobWatchHealth;
};

/** Projects stored or legacy `JobWatch` fields into its explicit health state. */
export function jobWatchHealthOf(watch: JobWatch): JobWatchHealth {
  if (watch.health !== undefined) {
    return watch.health;
  }
  const prior =
    watch.problem !== undefined
      ? { problem: watch.problem, remindedAt: watch.remindedAt ?? 0 }
      : undefined;
  if (watch.unreadable !== undefined) {
    return {
      kind: "unreadable",
      count: watch.unreadable.count,
      ...(watch.unreadable.remindedAt !== undefined && {
        remindedAt: watch.unreadable.remindedAt,
      }),
      ...(prior !== undefined && { prior }),
    };
  }
  if (prior !== undefined) {
    return { kind: "incident", ...prior };
  }
  return { kind: "healthy" };
}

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
  const { next, notices } = observeJobWatch(name, watch, now, report);
  syncJobWatch(watch, next);
  save(watch, notices);
  try {
    await bounded(deliver);
  } catch {
    return false;
  }
  return report !== "unknown";
}

function syncJobWatch(target: JobWatch, next: JobWatch): void {
  target.since = next.since;
  if (next.after === undefined) {
    delete target.after;
  } else {
    target.after = next.after;
  }
  if (next.checkedAt === undefined) {
    delete target.checkedAt;
  } else {
    target.checkedAt = next.checkedAt;
  }
  if (next.problem === undefined) {
    delete target.problem;
  } else {
    target.problem = next.problem;
  }
  if (next.remindedAt === undefined) {
    delete target.remindedAt;
  } else {
    target.remindedAt = next.remindedAt;
  }
  if (next.unreadable === undefined) {
    delete target.unreadable;
  } else {
    target.unreadable = next.unreadable;
  }
  target.health = next.health;
}

export type JobWatchObservation = {
  readonly next: JobWatch;
  readonly notices: Set<string>;
};

/** Pure transition for a job watch observation; preserves prior incident state across unreadable reads. */
export function observeJobWatch(
  name: string,
  watch: JobWatch,
  now: number,
  report: Report | "unknown" | undefined,
): JobWatchObservation {
  const notices = new Set<string>();
  const prevHealth = jobWatchHealthOf(watch);
  const priorIncident =
    prevHealth.kind === "incident"
      ? { problem: prevHealth.problem, remindedAt: prevHealth.remindedAt }
      : prevHealth.kind === "unreadable"
        ? prevHealth.prior
        : undefined;

  if (report === "unknown") {
    const count = (prevHealth.kind === "unreadable" ? prevHealth.count : 0) + 1;
    let remindedAt = prevHealth.kind === "unreadable" ? prevHealth.remindedAt : undefined;
    if (count >= READ_FAILURES && (remindedAt === undefined || now - remindedAt >= REMIND_MS)) {
      remindedAt = now;
      notices.add(`Cloud watchdog cannot check ${name}. The last known result may be out of date.`);
    }
    const health: JobWatchHealth = {
      kind: "unreadable",
      count,
      ...(remindedAt !== undefined && { remindedAt }),
      ...(priorIncident !== undefined && { prior: priorIncident }),
    };
    const next: JobWatch = {
      since: watch.since,
      ...(watch.after !== undefined && { after: watch.after }),
      ...(watch.checkedAt !== undefined && { checkedAt: watch.checkedAt }),
      ...(priorIncident !== undefined && {
        problem: priorIncident.problem,
        remindedAt: priorIncident.remindedAt,
      }),
      unreadable: { count, ...(remindedAt !== undefined && { remindedAt }) },
      health,
    };
    return { next, notices };
  }

  let after = watch.after;
  let since = watch.since;
  if (report !== undefined) {
    if (report.gap) {
      notices.add(
        `${name}: history gap. Some results may have been removed since the previous check.`,
      );
    }
    for (const run of report.failures) {
      notices.add(describe(name, run));
    }
    after = report.last?.id;
    since = Math.max(since, report.last?.endedAt ?? 0, (report.lostThrough ?? -1) + 1);
  }

  const problem = report === undefined ? `${name} is missing` : current(name, report, now);
  if (problem !== undefined) {
    const sameIncident = priorIncident?.problem === problem;
    const prevRemindedAt = sameIncident ? priorIncident.remindedAt : undefined;
    const shouldRemind =
      !sameIncident || prevRemindedAt === undefined || now - prevRemindedAt >= REMIND_MS;
    const remindedAt = shouldRemind ? now : prevRemindedAt;
    if (shouldRemind) {
      notices.add(problem);
    }
    const health: JobWatchHealth = { kind: "incident", problem, remindedAt };
    return {
      next: {
        since,
        ...(after !== undefined && { after }),
        checkedAt: now,
        problem,
        remindedAt,
        health,
      },
      notices,
    };
  }

  return {
    next: {
      since,
      ...(after !== undefined && { after }),
      checkedAt: now,
      health: { kind: "healthy" },
    },
    notices,
  };
}
