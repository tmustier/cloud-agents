import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import {
  clockOf,
  isMissed,
  isOff,
  receiptOf,
  scheduleLabel,
} from "../clients/pi-roam/schedule-label.ts";
import type { ScheduleRow } from "../clients/pi-roam/schedule-label.ts";
import { api } from "./api.ts";
import { useEndings } from "./endings.ts";
import { usePresence } from "./held.tsx";
import { useAction, useNow } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const EXIT_MS = 200;

/** What an agent does again and again: when, what came of it last, and when next, with what its owner can do about it. */
export function Standing({
  agent,
  schedules,
  refresh,
}: {
  agent: string;
  schedules: ReadonlyArray<ScheduleRow>;
  refresh: () => Promise<void>;
}) {
  if (schedules.length === 0) {
    return null;
  }
  return (
    <ul className="standing" aria-label="Schedules">
      {schedules.map((row) => (
        <JobItem key={row.id} agent={agent} row={row} refresh={refresh} />
      ))}
    </ul>
  );
}

function JobItem({
  agent,
  row,
  refresh,
}: {
  agent: string;
  row: ScheduleRow;
  refresh: () => Promise<void>;
}) {
  const { keeps } = useEndings(agent, refresh);
  const visible = keeps(row.id);
  const { mounted, shown } = usePresence(visible, EXIT_MS);
  if (!mounted) {
    return null;
  }
  return (
    <li className="job-item" data-leaving={shown ? undefined : ""} inert={!visible}>
      <div className="job-item-inner">
        <Job agent={agent} row={row} refresh={refresh} />
      </div>
    </li>
  );
}

function Job({
  agent,
  row,
  refresh,
}: {
  agent: string;
  row: ScheduleRow;
  refresh: () => Promise<void>;
}) {
  const now = useNow();
  const receipt = receiptOf(row, now);
  const { isPaused = false } = row;
  return (
    <details className="job" data-off={isOff([row], now) ? "" : undefined}>
      <summary>
        <span className="sign" aria-hidden="true" />
        <span className="gist">
          {row.name ?? scheduleLabel(row, "en")}
          {row.name !== undefined && <span className="quiet"> · {scheduleLabel(row, "en")}</span>}
          {(isPaused || receipt !== undefined) && (
            <span className="quiet"> · {isPaused ? "paused" : receipt}</span>
          )}
        </span>
        <ChevronIcon />
      </summary>
      <JobDetails agent={agent} row={row} refresh={refresh} />
    </details>
  );
}

/** What a schedule does, how it went, and what its owner can do about it. */
export function JobDetails({
  agent,
  row,
  refresh,
  thread,
}: {
  agent: string;
  row: ScheduleRow;
  refresh: () => Promise<void>;
  /** The way to its thread, where that is not on screen already. */
  thread?: ReactNode;
}) {
  const now = useNow();
  const { endSchedule } = useEndings(agent, refresh);
  const { pending, problem, run } = useAction();
  // What it last came to when it was told to run: another result, or a later one, is that run's.
  const [askedAt, setAskedAt] = useState<number>();
  const { id, message, script, last, runs, isPaused = false } = row;
  const isRunning = askedAt !== undefined && (last?.at ?? 0) < askedAt;
  const receipt = receiptOf(row, now);
  const act = (what: "run" | "pause" | "resume") =>
    void run(async () => {
      const at = Date.now();
      await api.schedule(agent, what, id);
      if (what === "run") {
        setAskedAt(at);
      }
      await refresh();
    });
  return (
    <div className="job-details">
      <p className="gist-of-job">{message}</p>
      <dl>
        <div>
          <dt>Last</dt>
          <dd>
            {receipt === undefined ? "Has not run yet" : capital(receipt)}
            {last?.why !== undefined && <span className="why">{last.why}</span>}
          </dd>
        </div>
        {runs !== undefined && (
          <div>
            <dt>So far</dt>
            <dd>{countWords(runs, script !== undefined)}</dd>
          </div>
        )}
        <div>
          <dt>Next</dt>
          <dd>{nextWords(row, now)}</dd>
        </div>
        {thread !== undefined && (
          <div>
            <dt>Thread</dt>
            <dd>{thread}</dd>
          </div>
        )}
      </dl>
      <details className="script">
        <summary>
          <span className="gist">
            {script === undefined ? "Instructions" : "Instructions and script"}
          </span>
          <ChevronIcon />
        </summary>
        <p>{message}</p>
        {script !== undefined && (
          <>
            <p className="quiet">The agent is woken only if this prints something or fails:</p>
            <pre className="code">{script}</pre>
          </>
        )}
      </details>
      <Notice problem={problem} />
      <div className="buttons">
        <Button hierarchy="secondary" disabled={pending || isRunning} onClick={() => act("run")}>
          {isRunning ? "Running…" : "Run now"}
        </Button>
        {!("once" in row.time) && (
          <Button
            hierarchy="secondary"
            disabled={pending}
            onClick={() => act(isPaused ? "resume" : "pause")}
          >
            {isPaused ? "Resume" : "Pause"}
          </Button>
        )}
        <Button hierarchy="tertiary" disabled={pending} onClick={() => endSchedule(id)}>
          End
        </Button>
      </div>
    </div>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function nextWords(row: ScheduleRow, now: number): string {
  if (row.isPaused === true) {
    return "Not until you resume it";
  }
  return isMissed(row, now)
    ? "Unclear, as it should have run. Run now starts it again."
    : clockOf(row.nextAt, now);
}

const times = (count: number) => (count === 1 ? "once" : count === 2 ? "twice" : `${count} times`);

function countWords({ all, woke }: { all: number; woke: number }, hasScript: boolean): string {
  const ran = `Ran ${times(all)}`;
  return hasScript
    ? `${ran}, ${woke === 0 ? "found nothing yet" : `found something ${times(woke)}`}`
    : ran;
}
