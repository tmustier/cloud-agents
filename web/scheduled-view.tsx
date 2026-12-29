import { Button } from "@earendil-works/elanor-react";
import { useMemo } from "react";
import type { ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { watchLabel } from "../clients/pi-roam/watch-label.ts";
import { useEndings } from "./endings.ts";
import { usePresence } from "./held.tsx";
import { go, useAction, useNow } from "./hooks.ts";
import { useBringBack } from "./away.ts";
import { dueWords } from "./later.ts";
import { PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { lastWords, nextWords, oftenWords, timelineOf } from "./scheduled.ts";
import type { Job } from "./scheduled.ts";
import { JobDetails } from "./standing.tsx";

const EXIT_MS = 200;

type Refresh = () => Promise<void>;

/** What starts by itself, by the day it is due: a line for each, which opens to what its owner can do about it. */
export function ScheduledView({
  agents,
  refresh,
  needs,
  isShown,
  onMenu,
}: {
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
  needs: number;
  isShown: boolean;
  onMenu: () => void;
}) {
  const now = useNow();
  const parts = useMemo(() => timelineOf(agents, now), [agents, now]);
  return (
    <section className="chat" aria-label="Scheduled">
      <PlaceBar title="Scheduled" needs={needs} isShown={isShown} onMenu={onMenu} />
      <div className="scroll">
        <div className="rows scheduled">
          {parts.length === 0 && (
            <p className="quiet">
              Nothing is scheduled. Ask an agent to do something every day, or at a time, and it
              shows here. So does a thread you put off until later.
            </p>
          )}
          {parts.map(({ heading, entries }) => (
            <section key={heading}>
              <h2>{heading}</h2>
              <ul>
                {entries.map((entry) =>
                  entry.kind === "job" ? (
                    <JobLine
                      key={`${entry.agent.id} ${entry.row.id}`}
                      agent={entry.agent}
                      row={entry.row}
                      refresh={refresh}
                    />
                  ) : entry.kind === "watch" ? (
                    <WatchLine
                      key={`${entry.agent.id} ${entry.url}`}
                      agent={entry.agent}
                      url={entry.url}
                      refresh={refresh}
                    />
                  ) : (
                    <LaterLine
                      key={`${entry.agent.id} later`}
                      agent={entry.agent}
                      at={entry.at}
                      agents={agents}
                      refresh={refresh}
                    />
                  ),
                )}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}

/** A thread its owner put off. */
function LaterLine({
  agent,
  at,
  agents,
  refresh,
}: {
  agent: AgentRow;
  at: number | undefined;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const now = useNow();
  const bringBack = useBringBack(agents);
  const { pending, problem, run } = useAction();
  return (
    <li className="job-item">
      <details className="job job-line">
        <summary>
          <b>{agent.name}</b>
          <time>{at === undefined ? "when new" : dueWords(at, now)}</time>
          <span className="quiet">
            {at === undefined ? "You put it off until it has news" : "You put it off"}
          </span>
        </summary>
        <Notice problem={problem} />
        <div className="buttons">
          <Button
            hierarchy="secondary"
            disabled={pending}
            onClick={() =>
              void run(async () => {
                await bringBack.show(agent.id);
                await refresh();
              })
            }
          >
            Bring back now
          </Button>
        </div>
        <OpenChat agent={agent} />
      </details>
    </li>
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
            {[
              ...(row.name === undefined ? [] : [agent.name]),
              oftenWords(row) ?? `Once · ${row.message}`,
            ].join(" · ")}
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
