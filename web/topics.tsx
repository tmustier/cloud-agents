import { Button } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { AgentRow, AgentTopic } from "../clients/pi-roam/agent-row.ts";
import { clockOf } from "../clients/pi-roam/schedule-label.ts";
import { usePresence } from "./held.tsx";
import { ChevronIcon, DoneIcon } from "./icons.tsx";
import { Group, Item } from "./settings-part.tsx";
import { GROUPS, topicsLine } from "./topics-line.ts";

// agent-default (not a user rule): 2026-12-27 — a conversation about one thing says where it stands by itself.
const FROM = 2;
const POPUP_MS = 160;

/** One line on what a conversation is about, which opens over it to where each thing stands. */
export function Topics({
  topics,
  onGoOn,
}: {
  topics: AgentRow["topics"];
  /** Undefined for a reader who can't write here. */
  onGoOn: GoOn;
}) {
  const [isOpen, setOpen] = useState(false);
  const { mounted, shown } = usePresence(isOpen, POPUP_MS);
  const [now] = useState(Date.now);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const close = (event: PointerEvent | KeyboardEvent) => {
      const isInside = event
        .composedPath()
        .some((one) => root.current !== null && one === root.current);
      if ("key" in event ? event.key === "Escape" : !isInside) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [isOpen]);
  if (topics === undefined || topics.list.length < FROM) {
    return null;
  }
  const { list, at } = topics;
  return (
    <section ref={root} className="topics" aria-label="Where it stands">
      <button
        type="button"
        className="topics-line"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        <b>Where it stands</b>
        <span className="gist">{topicsLine(list)}</span>
        <ChevronIcon />
      </button>
      {mounted && (
        <div className="topics-list" data-open={shown ? "" : undefined} inert={!isOpen}>
          <Groups
            list={list}
            onGoOn={
              onGoOn &&
              ((topic) => {
                setOpen(false);
                onGoOn(topic);
              })
            }
          />
          <p className="quiet">As of {clockOf(at, now)}</p>
        </div>
      )}
    </section>
  );
}

type GoOn = ((topic: AgentTopic) => void) | undefined;

function Groups({ list, onGoOn }: { list: ReadonlyArray<AgentTopic>; onGoOn: GoOn }) {
  return GROUPS.map(({ state, heading }) => {
    const inIt = list.filter((topic) => topic.state === state);
    return inIt.length === 0 ? null : (
      <div key={state} role="group" aria-label={heading}>
        <h2>{heading}</h2>
        {inIt.map((topic) => (
          <div key={topic.title} className="topic" data-state={state}>
            <h3>
              {state === "done" && <DoneIcon />}
              {topic.title}
            </h3>
            {topic.note !== undefined && <p>{topic.note}</p>}
            {onGoOn !== undefined && state !== "done" && (
              <button
                type="button"
                aria-label={`Go on with ${topic.title}`}
                onClick={() => onGoOn(topic)}
              >
                Go on
              </button>
            )}
          </div>
        ))}
      </div>
    );
  });
}

/** The same as rows of a card, each of which opens to the whole of its note. */
export function TopicCard({ topics, onGoOn }: { topics: AgentRow["topics"]; onGoOn: GoOn }) {
  if (topics === undefined || topics.list.length < FROM) {
    return null;
  }
  const done = topics.list.filter(({ state }) => state === "done");
  return (
    <Group title="Where it stands">
      {GROUPS.flatMap(({ state, heading }) =>
        state === "done"
          ? []
          : topics.list
              .filter((topic) => topic.state === state)
              .map((topic) => (
                <Item
                  key={topic.title}
                  name={topic.title}
                  detail={topic.note}
                  value={state === "open" ? undefined : heading}
                  isToDo={state === "yours"}
                >
                  {topic.note === undefined && onGoOn === undefined
                    ? undefined
                    : () =>
                        onGoOn !== undefined && (
                          <Button
                            hierarchy="secondary"
                            aria-label={`Go on with ${topic.title}`}
                            onClick={() => onGoOn(topic)}
                          >
                            Go on
                          </Button>
                        )}
                </Item>
              )),
      )}
      {done.length > 0 && (
        <Item name="Done" value={String(done.length)}>
          {() =>
            done.map(({ title, note }) => (
              <div key={title} className="topic-done">
                <p>{title}</p>
                {note !== undefined && <p className="quiet">{note}</p>}
              </div>
            ))
          }
        </Item>
      )}
    </Group>
  );
}
