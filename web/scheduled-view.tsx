import { Button } from "@earendil-works/elanor-react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { watchLabel } from "../clients/pi-roam/watch-label.ts";
import { useEndings } from "./endings.ts";
import { usePresence } from "./held.tsx";
import { back, go, useNow } from "./hooks.ts";
import { BackIcon, ChevronIcon } from "./icons.tsx";
import { jobsOf, lastWords, nextWords, oftenWords } from "./scheduled.ts";
import type { Job } from "./scheduled.ts";
import { JobDetails } from "./standing.tsx";

const EXIT_MS = 200;

type Refresh = () => Promise<void>;

/** What agents do by the clock or on an alarm: a line for each, which opens to what its owner can do about it. */
export function ScheduledView({
  agents,
  refresh,
}: {
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const { repeating, once, watching, checks } = useMemo(() => jobsOf(agents), [agents]);
  const [showsChecks, setShowsChecks] = useState(false);
  const lines = (jobs: ReadonlyArray<Job>) =>
    jobs.map((job) => <JobLine key={job.row.id} {...job} refresh={refresh} />);
  const isEmpty = repeating.length + once.length + watching.length + checks.length === 0;
  return (
    <section className="chat" aria-label="Scheduled">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Scheduled</h1>
      </header>
      <div className="scroll">
        <div className="rows scheduled">
          {isEmpty && (
            <p className="quiet">
              Nothing is scheduled. Ask an agent to do something every day, or at a time, and it
              shows here.
            </p>
          )}
          <Part heading="Repeating" count={repeating.length}>
            {lines(repeating)}
          </Part>
          <Part heading="Once" count={once.length}>
            {lines(once)}
          </Part>
          <Part heading="Watching" count={watching.length}>
            {watching.map(({ agent, url }) => (
              <WatchLine key={`${agent.id} ${url}`} agent={agent} url={url} refresh={refresh} />
            ))}
          </Part>
          {checks.length > 0 && (
            <section>
              <h2>
                <button
                  type="button"
                  aria-expanded={showsChecks}
                  onClick={() => setShowsChecks(!showsChecks)}
                >
                  Short checks <span className="count">{checks.length}</span>
                  <ChevronIcon />
                </button>
              </h2>
              <p className="quiet">
                Agents looking in on their own work, such as a test that is running. They end by
                themselves.
              </p>
              {showsChecks && <ul>{lines(checks)}</ul>}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

function Part({
  heading,
  count,
  children,
}: {
  heading: string;
  count: number;
  children: ReactNode;
}) {
  return count === 0 ? null : (
    <section>
      <h2>
        {heading} <span className="count">{count}</span>
      </h2>
      <ul>{children}</ul>
    </section>
  );
}

function OpenChat({ agent }: { agent: AgentRow }) {
  return (
    <a
      className="open-chat"
      href={`/a/${agent.id}`}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(`/a/${agent.id}`);
        }
      }}
    >
      Open {agent.name}
    </a>
  );
}

function Leaving({ isGone, children }: { isGone: boolean; children: ReactNode }) {
  const { mounted, shown } = usePresence(!isGone, EXIT_MS);
  return mounted ? (
    <li className="job-item" data-leaving={shown ? undefined : ""} inert={isGone}>
      <div className="job-item-inner">{children}</div>
    </li>
  ) : null;
}

function JobLine({ agent, row, refresh }: Job & { refresh: Refresh }) {
  const now = useNow();
  const { keeps } = useEndings(agent.id, refresh);
  const last = lastWords(row, now);
  return (
    <Leaving isGone={!keeps(row.id)}>
      <details className="job job-line">
        <summary>
          <b>{row.name ?? agent.name}</b>
          <time>{nextWords(row, now)}</time>
          <span className="quiet">
            {[...(row.name === undefined ? [] : [agent.name]), oftenWords(row) ?? row.message].join(
              " · ",
            )}
            {last !== undefined && (
              <>
                {" · "}
                <span data-amiss={last.isAmiss ? "" : undefined}>{last.text}</span>
              </>
            )}
          </span>
        </summary>
        <JobDetails agent={agent.id} row={row} refresh={refresh} />
        <OpenChat agent={agent} />
      </details>
    </Leaving>
  );
}

function WatchLine({ agent, url, refresh }: { agent: AgentRow; url: string; refresh: Refresh }) {
  const { keeps, endWatch } = useEndings(agent.id, refresh);
  return (
    <Leaving isGone={!keeps(url)}>
      <details className="job job-line">
        <summary>
          <b>{agent.name}</b>
          <span className="quiet">Wakes when {watchLabel(url)} fails</span>
        </summary>
        <div className="buttons">
          <Button hierarchy="secondary" onClick={() => endWatch(url)}>
            Stop watching
          </Button>
        </div>
        <OpenChat agent={agent} />
      </details>
    </Leaving>
  );
}
