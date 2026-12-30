import { useMinute } from "./minute.ts";
import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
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
import { Fold } from "./fold.tsx";
import { usePresence } from "./held.tsx";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";

const EXIT_MS = 200;
// agent-default (not a user rule): 2026-12-30 — the length up to which instructions are in full in the three lines they have on a phone.
const SHORT = 110;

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
  return schedules.map((row) => <JobItem key={row.id} agent={agent} row={row} refresh={refresh} />);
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
  const now = useMinute();
  const receipt = receiptOf(row, now);
  const { name, isPaused = false } = row;
  const when = scheduleLabel(row, "en");
  const off = isOff([row], now);
  return (
    <Fold
      sign={<CalendarMonthIcon />}
      title={
        <span className="job" data-off={off ? "" : undefined}>
          <span className="name">{name ?? when}</span>
          {isPaused && <span> · paused</span>}
          {name !== undefined && <span className="interval"> · {when}</span>}
          {off && <span className="amiss">{receipt}</span>}
        </span>
      }
    >
      <JobDetails agent={agent} row={row} refresh={refresh} />
    </Fold>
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
  const now = useMinute();
  const { endSchedule } = useEndings(agent, refresh);
  const { pending, problem, run } = useAction();
  // What it last came to when it was told to run: another result, or a later one, is that run's.
  const [askedAt, setAskedAt] = useState<number>();
  const { id, message, script, last, runs, isPaused = false } = row;
  const isLong = message.length > SHORT || message.includes("\n");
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
      {(isLong || script !== undefined) && (
        <Fold title={isLong ? "All of what it is told" : "Script"}>
          {isLong && <p className="instructions">{message}</p>}
          {script !== undefined && (
            <>
              <p className="quiet">The agent is woken only if this prints something or fails:</p>
              <pre className="code">{script}</pre>
            </>
          )}
        </Fold>
      )}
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
