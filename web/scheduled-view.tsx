import { Button } from "@earendil-works/elanor-react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { AgentLink } from "./agent-link.tsx";
import { useEndings } from "./endings.ts";
import { usePresence } from "./held.tsx";
import { useAction, useNow } from "./hooks.ts";
import { useBringBack } from "./away.ts";
import { ChevronIcon } from "./icons.tsx";
import { PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { amissWords, timelineOf, titleOf, whenOf } from "./scheduled.ts";
import type { Entry, Part } from "./scheduled.ts";
import { Item } from "./settings-part.tsx";
import { JobDetails } from "./standing.tsx";

const EXIT_MS = 200;

type Refresh = () => Promise<void>;
type Of<Kind extends Entry["kind"]> = Extract<Entry, { kind: Kind }>;

/** What starts by itself: what repeats, by how often, and what is to come once. */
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
          {parts.map((part) => (
            <PartOf key={part.heading} part={part} agents={agents} refresh={refresh} />
          ))}
        </div>
      </div>
    </section>
  );
}

function PartOf({
  part: { heading, entries, isFolded },
  agents,
  refresh,
}: {
  part: Part;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const now = useNow();
  const [chosen, setChosen] = useState<boolean>();
  const isOpen =
    chosen ??
    (!isFolded ||
      entries.some((entry) => entry.kind === "job" && amissWords(entry.row, now) !== undefined));
  const title = (
    <>
      {heading} <span className="count">{entries.length}</span>
    </>
  );
  return (
    <section className="settings-group" aria-label={heading}>
      <h2>
        {isFolded ? (
          <button type="button" aria-expanded={isOpen} onClick={() => setChosen(!isOpen)}>
            {title}
            <ChevronIcon />
          </button>
        ) : (
          title
        )}
      </h2>
      {isOpen && (
        <ul className="settings-card">
          {entries.map((entry, index) => {
            const when = whenOf(entry, now);
            const before = heading === "Coming up" ? entries[index - 1] : undefined;
            const isSameDay = before !== undefined && whenOf(before, now)?.days === when?.days;
            return (
              <Row
                key={keyOf(entry)}
                entry={entry}
                when={
                  when && (
                    <time className="when">
                      {when.time}
                      {when.days !== undefined && (
                        <span className={isSameDay ? "sr-only" : "quiet"}>{when.days}</span>
                      )}
                    </time>
                  )
                }
                agents={agents}
                refresh={refresh}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

function keyOf(entry: Entry): string {
  const of = entry.kind === "job" ? entry.row.id : entry.kind === "watch" ? entry.url : "later";
  return `${entry.agent.id} ${of}`;
}

function Row({
  entry,
  when,
  agents,
  refresh,
}: {
  entry: Entry;
  when: ReactNode;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  switch (entry.kind) {
    case "job":
      return <JobRow entry={entry} when={when} refresh={refresh} />;
    case "watch":
      return <WatchRow entry={entry} refresh={refresh} />;
    case "later":
      return <LaterRow entry={entry} when={when} agents={agents} refresh={refresh} />;
  }
}

/** A thread its owner put off. */
function LaterRow({
  entry,
  when,
  agents,
  refresh,
}: {
  entry: Of<"later">;
  when: ReactNode;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const { agent } = entry;
  const { title, detail } = titleOf(entry);
  const bringBack = useBringBack(agents);
  const { pending, problem, run } = useAction();
  return (
    <li>
      <Item name={title} detail={detail} icon={when}>
        {() => (
          <>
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
            <AgentLink agent={agent.id}>Open thread</AgentLink>
          </>
        )}
      </Item>
    </li>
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

function JobRow({ entry, when, refresh }: { entry: Of<"job">; when: ReactNode; refresh: Refresh }) {
  const now = useNow();
  const { agent, row } = entry;
  const { keeps } = useEndings(agent.id, refresh);
  const { title, detail } = titleOf(entry);
  const amiss = amissWords(row, now);
  return (
    <Leaving isGone={!keeps(row.id)}>
      <Item
        name={title}
        detail={
          detail === undefined && amiss === undefined ? undefined : (
            <>
              {detail !== undefined && <span className="line">{detail}</span>}
              {amiss !== undefined && <span data-amiss="">{amiss}</span>}
            </>
          )
        }
        value={row.isPaused === true ? "Paused" : undefined}
        icon={when}
      >
        {() => (
          <JobDetails
            agent={agent.id}
            row={row}
            refresh={refresh}
            thread={<AgentLink agent={agent.id}>{agent.name}</AgentLink>}
          />
        )}
      </Item>
    </Leaving>
  );
}

function WatchRow({ entry, refresh }: { entry: Of<"watch">; refresh: Refresh }) {
  const { agent, url } = entry;
  const { keeps, endWatch } = useEndings(agent.id, refresh);
  const { title, detail } = titleOf(entry);
  return (
    <Leaving isGone={!keeps(url)}>
      <Item name={title} detail={detail}>
        {() => (
          <>
            <div className="buttons">
              <Button hierarchy="secondary" onClick={() => endWatch(url)}>
                Stop watching
              </Button>
            </div>
            <AgentLink agent={agent.id}>Open thread</AgentLink>
          </>
        )}
      </Item>
    </Leaving>
  );
}
