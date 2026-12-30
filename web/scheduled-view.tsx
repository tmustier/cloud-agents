import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { PauseIcon } from "@earendil-works/elanor-icons-react/pause";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { Button } from "@earendil-works/elanor-react";
import { use, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { AgentLink } from "./agent-link.tsx";
import { useBringBack } from "./away.ts";
import { Cloud, Loading } from "./cloud.tsx";
import { useEndings } from "./endings.ts";
import { useFlight } from "./flight.ts";
import { ticks } from "./haptics.ts";
import { prefersReducedMotion, usePresence } from "./held.tsx";
import { useAction } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { MenuMoodContext, PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { amissWords, countdown, lineOf, timelineOf, titleOf, whenOf } from "./scheduled.ts";
import type { Entry, Part, Slot } from "./scheduled.ts";
import { poke } from "./sky.tsx";
import { skyAt } from "./sky-colors.ts";
import { JobDetails } from "./standing.tsx";

const EXIT_MS = 200;
const MINUTE = 60_000;

type Refresh = () => Promise<void>;
type Of<Kind extends Entry["kind"]> = Extract<Entry, { kind: Kind }>;

const today = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What starts by itself: today as it goes, with the cloud where the day has got to, and what comes after it. */
function ScheduledViewScreen({
  agents,
  refresh,
  needs,
  isShown,
  onMenu,
}: {
  /** Undefined until they are read. */
  agents: ReadonlyArray<AgentRow> | undefined;
  refresh: Refresh;
  needs: number;
  isShown: boolean;
  onMenu: () => void;
}) {
  const now = useMinute();
  const parts = useMemo(() => timelineOf(agents ?? [], now), [agents, now]);
  const cloud = useRef<HTMLSpanElement>(null);
  const slots = parts.find(({ name }) => name === "today")?.slots ?? [];
  return (
    <section className="chat" aria-label="Scheduled">
      <PlaceBar
        title="Scheduled"
        needs={needs}
        isShown={isShown}
        hasCloudElsewhere
        onMenu={onMenu}
      />
      <div className="scroll">
        {agents === undefined ? (
          <div className="rows">
            <Loading />
          </div>
        ) : parts.length === 0 ? (
          <div className="nothing-scheduled">
            <DayCloud ref={cloud} isShown={isShown} />
            <h2>Nothing scheduled</h2>
            <p className="quiet">Ask an agent to do something every day, or at a time.</p>
          </div>
        ) : (
          <div className="rows scheduled">
            <section aria-label="Today">
              <h2>
                Today <span>{today.format(now)}</span>
              </h2>
              <Day slots={slots} agents={agents} now={now} refresh={refresh}>
                <DayCloud ref={cloud} isShown={isShown} />
              </Day>
            </section>
            {parts
              .filter(({ name }) => name !== "today")
              .map((part) => (
                <PartOf key={part.name} part={part} agents={agents} now={now} refresh={refresh} />
              ))}
          </div>
        )}
      </div>
    </section>
  );
}

export const ScheduledView = deferCovered(
  "scheduled",
  ScheduledViewScreen,
  (a, b) => !a.isShown && !b.isShown,
);

/** The app's one cloud, which flies here from where it was on the screen before. */
function DayCloud({ ref, isShown }: { ref: RefObject<HTMLSpanElement | null>; isShown: boolean }) {
  const mood = use(MenuMoodContext);
  useFlight(ref, isShown);
  return (
    <span ref={ref} className="day-cloud" data-cloud-home="" aria-hidden="true">
      <button
        ref={ticks}
        type="button"
        tabIndex={-1}
        onClick={() => {
          if (!prefersReducedMotion()) {
            poke(ref.current, false);
          }
        }}
      >
        <Cloud mood={mood} />
      </button>
    </span>
  );
}

type Sky = CSSProperties & { "--sky": string; "--sky-next"?: string };

// agent-default (not a user rule): 2026-12-30 — how much of what comes next shows below the present time.
const ROOM_BELOW = 80;

/** Scrolls the page to an element below its end. `scrollIntoView` would also undo the slide of a screen on its way in. */
function bringUp(element: HTMLElement): void {
  const scroller = element.closest(".scroll");
  if (scroller === null) {
    return;
  }
  const hidden =
    element.getBoundingClientRect().bottom + ROOM_BELOW - scroller.getBoundingClientRect().bottom;
  if (hidden > 0) {
    scroller.scrollTop += hidden;
  }
}

/** Today along a line in the colours that the sky has at each time. */
function Day({
  slots,
  agents,
  now,
  refresh,
  children,
}: {
  slots: ReadonlyArray<Slot>;
  agents: ReadonlyArray<AgentRow>;
  now: number;
  refresh: Refresh;
  children: ReactNode;
}) {
  const line = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (line.current !== null) {
      bringUp(line.current);
    }
  }, []);
  const over = slots.filter(({ at = now }) => at <= now);
  const toCome = slots.slice(over.length);
  const next = toCome[0]?.at;
  const stops = [...over.map(({ at }) => at ?? now), now, ...toCome.map(({ at }) => at ?? now)].map(
    skyAt,
  );
  const skyOf = (index: number): Sky => ({
    "--sky": stops[index] ?? "",
    ...(stops[index + 1] !== undefined && { "--sky-next": stops[index + 1] }),
  });
  const rowOf = (slot: Slot, index: number) => (
    <Row
      key={keyOf(slot.entry)}
      slot={slot}
      sky={skyOf(index)}
      agents={agents}
      now={now}
      refresh={refresh}
    />
  );
  return (
    <ul className="day">
      {over.map(rowOf)}
      <li ref={line} className="now" style={skyOf(over.length)}>
        <time>{clock.format(now)}</time>
        {children}
        <span>{next === undefined ? "Nothing more today" : `Next in ${countdown(next, now)}`}</span>
      </li>
      {toCome.map((slot, index) => rowOf(slot, over.length + 1 + index))}
    </ul>
  );
}

function PartOf({
  part: { heading, slots, isFolded },
  agents,
  now,
  refresh,
}: {
  part: Part;
  agents: ReadonlyArray<AgentRow>;
  now: number;
  refresh: Refresh;
}) {
  const [chosen, setChosen] = useState<boolean>();
  const isOpen =
    chosen ??
    (!isFolded ||
      slots.some(({ entry }) => entry.kind === "job" && amissWords(entry.row, now) !== undefined));
  const hasTimes = slots.some((slot) => whenOf(slot, now) !== undefined);
  return (
    <section aria-label={heading}>
      <h2>
        {isFolded ? (
          <button type="button" aria-expanded={isOpen} onClick={() => setChosen(!isOpen)}>
            {heading} <span>{slots.length}</span>
            <ChevronIcon />
          </button>
        ) : (
          heading
        )}
      </h2>
      {isOpen && (
        <ul className={hasTimes ? undefined : "timeless"}>
          {slots.map((slot) => (
            <Row
              key={keyOf(slot.entry)}
              slot={slot}
              hasTime={hasTimes}
              agents={agents}
              now={now}
              refresh={refresh}
            />
          ))}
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
  slot,
  hasTime = true,
  sky,
  agents,
  now,
  refresh,
}: {
  slot: Slot;
  /** Whether there is room for its time, also when it has none. */
  hasTime?: boolean;
  /** Where it is on the line of the day. */
  sky?: Sky;
  agents: ReadonlyArray<AgentRow>;
  now: number;
  refresh: Refresh;
}) {
  const { entry } = slot;
  const [isOpen, setOpen] = useState(false);
  const { keeps } = useEndings(entry.agent.id, refresh);
  const isGone =
    entry.kind === "job"
      ? !keeps(entry.row.id)
      : entry.kind === "watch"
        ? !keeps(entry.url)
        : false;
  const { mounted, shown } = usePresence(!isGone, EXIT_MS);
  if (!mounted) {
    return null;
  }
  const { title } = titleOf(entry);
  const when = whenOf(slot, now);
  const line = lineOf(slot, now);
  return (
    <li
      className="job-item"
      style={sky}
      data-leaving={shown ? undefined : ""}
      data-over={slot.isOver ? "" : undefined}
      data-amiss={line?.isAmiss === true ? "" : undefined}
      inert={isGone}
    >
      <div className="job-item-inner slot" role="group" aria-label={title}>
        <button
          type="button"
          className="slot-head"
          aria-expanded={isOpen}
          onClick={() => setOpen(!isOpen)}
        >
          {hasTime && <time>{when}</time>}
          <Mark slot={slot} now={now} />
          <span className="what">
            <span>{title}</span>
            {line !== undefined && <span className="quiet">{line.text}</span>}
          </span>
        </button>
        {isOpen && (
          <div className="slot-body">
            <div>
              <Details entry={entry} agents={agents} refresh={refresh} />
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

/** How an entry stands, at a glance: how far one that runs again and again is on its way to the next time. */
function Mark({ slot: { entry }, now }: { slot: Slot; now: number }) {
  if (entry.kind === "watch") {
    return (
      <span className="mark">
        <VisibilityIcon />
      </span>
    );
  }
  if (entry.kind === "later") {
    return (
      <span className="mark">
        <SnoozeIcon />
      </span>
    );
  }
  const { time, nextAt, isPaused } = entry.row;
  if (isPaused === true) {
    return (
      <span className="mark">
        <PauseIcon />
      </span>
    );
  }
  const left = "everyMinutes" in time ? (nextAt - now) / (time.everyMinutes * MINUTE) : undefined;
  const style: CSSProperties & { "--done"?: number } =
    left === undefined ? {} : { "--done": Math.min(1, Math.max(0, 1 - left)) };
  return (
    <span className="mark" data-kind={left === undefined ? "dot" : "ring"} style={style}>
      <i />
    </span>
  );
}

function Details({
  entry,
  agents,
  refresh,
}: {
  entry: Entry;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  switch (entry.kind) {
    case "job":
      return (
        <JobDetails
          agent={entry.agent.id}
          row={entry.row}
          refresh={refresh}
          thread={<AgentLink agent={entry.agent.id}>{entry.agent.name}</AgentLink>}
        />
      );
    case "watch":
      return <WatchDetails entry={entry} refresh={refresh} />;
    case "later":
      return <LaterDetails entry={entry} agents={agents} refresh={refresh} />;
  }
}

/** A thread its owner put off. */
function LaterDetails({
  entry: { agent },
  agents,
  refresh,
}: {
  entry: Of<"later">;
  agents: ReadonlyArray<AgentRow>;
  refresh: Refresh;
}) {
  const bringBack = useBringBack(agents);
  const { pending, problem, run } = useAction();
  return (
    <div className="job-details">
      <p>
        <AgentLink agent={agent.id}>Open thread</AgentLink>
      </p>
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
    </div>
  );
}

function WatchDetails({
  entry: { agent, url },
  refresh,
}: {
  entry: Of<"watch">;
  refresh: Refresh;
}) {
  const { endWatch } = useEndings(agent.id, refresh);
  return (
    <div className="job-details">
      <p>
        <AgentLink agent={agent.id}>Open thread</AgentLink>
      </p>
      <div className="buttons">
        <Button hierarchy="secondary" onClick={() => endWatch(url)}>
          Stop watching
        </Button>
      </div>
    </div>
  );
}
