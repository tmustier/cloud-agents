import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { PauseIcon } from "@earendil-works/elanor-icons-react/pause";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { Button } from "@earendil-works/elanor-react";
import { use, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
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
import {
  amissWords,
  countdown,
  gapWords,
  lineAfter,
  lineOf,
  timelineOf,
  titleOf,
  whenOf,
} from "./scheduled.ts";
import type { Entry, Part, Slot, Stretch } from "./scheduled.ts";
import { poke } from "./sky.tsx";
import { skyAt } from "./sky-colors.ts";
import { JobDetails } from "./standing.tsx";

const EXIT_MS = 200;
const MINUTE = 60_000;

type Of<Kind extends Entry["kind"]> = Extract<Entry, { kind: Kind }>;

const today = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What starts by itself: today as it goes, with the cloud where the day has got to, and what comes after it. */
function ScheduledViewScreen({
  agents,
  needs,
  isShown,
  onMenu,
}: {
  /** Undefined until they are read. */
  agents: ReadonlyArray<AgentRow> | undefined;
  needs: number;
  isShown: boolean;
  onMenu: () => void;
}) {
  const now = useMinute();
  const { parts, slots, line, timeless } = useMemo(() => {
    const all = timelineOf(agents ?? [], now);
    const ofToday = all.find(({ name }) => name === "today")?.slots ?? [];
    const from = Math.max(now, ...ofToday.map(({ at = now }) => at));
    return { parts: all, slots: ofToday, ...lineAfter(all, from, now) };
  }, [agents, now]);
  const often = parts.find(({ name }) => name === "often");
  const isLaterOnLine = line.some(
    (stretch) => stretch.kind === "heading" && stretch.name === "ahead",
  );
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
            <DayCloud isShown={isShown} />
            <h2>Nothing scheduled</h2>
            <p className="quiet">Ask an agent to do something every day or at a set time.</p>
          </div>
        ) : (
          <div className="rows scheduled">
            {often !== undefined && <Often part={often} agents={agents} now={now} />}
            <section aria-label="Today">
              <h2>
                Today <span>{today.format(now)}</span>
              </h2>
              <Day slots={slots} line={line} agents={agents} now={now}>
                <DayCloud isShown={isShown} />
              </Day>
            </section>
            {timeless.length > 0 && (
              <section aria-label="Later">
                {!isLaterOnLine && <h2>Later</h2>}
                <ul className="timeless">
                  {timeless.map((slot) => (
                    <Row
                      key={keyOf(slot.entry)}
                      slot={slot}
                      hasTime={false}
                      agents={agents}
                      now={now}
                    />
                  ))}
                </ul>
              </section>
            )}
            {parts
              .filter(({ name }) => !["often", "today", "tomorrow", "ahead"].includes(name))
              .map((part) => (
                <PartOf key={part.name} part={part} agents={agents} now={now} />
              ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** What runs again and again through the day, above it, each with how long until it runs next. */
function Often({
  part: { heading, slots },
  agents,
  now,
}: {
  part: Part;
  agents: ReadonlyArray<AgentRow>;
  now: number;
}) {
  const sky: Sky = { "--sky": skyAt(now) };
  return (
    <section className="often" aria-label={heading} style={sky}>
      <h2>{heading}</h2>
      <ul>
        {slots.map((slot) => (
          <Row key={keyOf(slot.entry)} slot={slot} isSoon agents={agents} now={now} />
        ))}
      </ul>
    </section>
  );
}

export const ScheduledView = deferCovered(
  "scheduled",
  ScheduledViewScreen,
  (a, b) => !a.isShown && !b.isShown,
);

/** The app's one cloud, which flies here from where it was on the screen before. */
function DayCloud({ isShown }: { isShown: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const mood = use(MenuMoodContext);
  useLayoutEffect(() => {
    const line = ref.current?.closest("li");
    if (line) {
      bringUp(line);
    }
  }, []);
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

/** Today along a line in the colours that the sky has at each time, and the days after it on the same line. */
function Day({
  slots,
  line,
  agents,
  now,
  children,
}: {
  slots: ReadonlyArray<Slot>;
  line: ReadonlyArray<Stretch>;
  agents: ReadonlyArray<AgentRow>;
  now: number;
  children: ReactNode;
}) {
  const over = slots.filter(({ at = now }) => at <= now);
  const toCome = slots.slice(over.length);
  const next = toCome[0]?.at;
  const stops = [
    ...over.map(({ at }) => at ?? now),
    now,
    ...toCome.map(({ at }) => at ?? now),
    ...line.map((stretch) => (stretch.kind === "slot" ? (stretch.slot.at ?? now) : stretch.at)),
  ].map(skyAt);
  const skyOf = (index: number): Sky => ({
    "--sky": stops[index] ?? "",
    ...(stops[index + 1] !== undefined && { "--sky-next": stops[index + 1] }),
  });
  const rowOf = (slot: Slot, index: number) => (
    <Row key={keyOf(slot.entry)} slot={slot} sky={skyOf(index)} agents={agents} now={now} />
  );
  const after = over.length + 1 + toCome.length;
  return (
    <ul className="day">
      {over.map(rowOf)}
      <li className="now" style={skyOf(over.length)}>
        <time>{clock.format(now)}</time>
        {children}
        <span>{next === undefined ? "Nothing more today" : `Next in ${countdown(next, now)}`}</span>
      </li>
      {toCome.map((slot, index) => rowOf(slot, over.length + 1 + index))}
      {line.map((stretch, index) => {
        const sky = skyOf(after + index);
        if (stretch.kind === "slot") {
          return rowOf(stretch.slot, after + index);
        }
        if (stretch.kind === "heading") {
          return (
            <li key={stretch.name} className="day-heading" style={sky}>
              <h2>
                {stretch.heading}
                {stretch.name === "tomorrow" && <span>{today.format(stretch.at)}</span>}
              </h2>
            </li>
          );
        }
        const style: Sky & { "--stretch": number } = {
          ...sky,
          "--stretch": Math.log2(stretch.days),
        };
        return (
          <li key={`gap ${stretch.at}`} className="day-gap" style={style}>
            <span>{gapWords(stretch.days)}</span>
            <i aria-hidden="true" />
          </li>
        );
      })}
    </ul>
  );
}

function PartOf({
  part: { heading, slots, isFolded },
  agents,
  now,
}: {
  part: Part;
  agents: ReadonlyArray<AgentRow>;
  now: number;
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
            <Row key={keyOf(slot.entry)} slot={slot} hasTime={hasTimes} agents={agents} now={now} />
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
  isSoon = false,
  agents,
  now,
}: {
  slot: Slot;
  /** Whether there is room for its time, also when it has none. */
  hasTime?: boolean;
  /** Whether it says how long until it runs next, after its name, in place of its time. */
  isSoon?: boolean;
  /** Where it is on the line of the day. */
  sky?: Sky;
  agents: ReadonlyArray<AgentRow>;
  now: number;
}) {
  const { entry } = slot;
  const [isOpen, setOpen] = useState(false);
  const { keeps } = useEndings(entry.agent.id);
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
          {hasTime && !isSoon && <time>{when}</time>}
          <Mark slot={slot} now={now} />
          <span className="what">
            <span>{title}</span>
            {line !== undefined && <span className="quiet">{line.text}</span>}
          </span>
          {isSoon && <span className="soon">{soonWords(entry, now)}</span>}
        </button>
        {isOpen && (
          <div className="slot-body">
            <div>
              <Details entry={entry} agents={agents} />
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

/** How long until one that runs again and again runs next, unless it is running or due. */
function soonWords(entry: Entry, now: number): string | undefined {
  if (entry.kind !== "job" || entry.row.startedAt !== undefined || entry.row.nextAt <= now) {
    return undefined;
  }
  return `in ${countdown(entry.row.nextAt, now)}`;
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

function Details({ entry, agents }: { entry: Entry; agents: ReadonlyArray<AgentRow> }) {
  switch (entry.kind) {
    case "job":
      return (
        <JobDetails
          agent={entry.agent.id}
          row={entry.row}
          thread={<AgentLink agent={entry.agent.id}>{entry.agent.name}</AgentLink>}
        />
      );
    case "watch":
      return <WatchDetails entry={entry} />;
    case "later":
      return <LaterDetails entry={entry} agents={agents} />;
  }
}

/** A thread its owner put off. */
function LaterDetails({
  entry: { agent },
  agents,
}: {
  entry: Of<"later">;
  agents: ReadonlyArray<AgentRow>;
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
          onClick={() => void run(() => bringBack.show(agent.id))}
        >
          Move back to Threads
        </Button>
      </div>
    </div>
  );
}

function WatchDetails({ entry: { agent, url } }: { entry: Of<"watch"> }) {
  const { endWatch } = useEndings(agent.id);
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
