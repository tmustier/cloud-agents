import { useEffect, useRef, useState } from "react";
import type { AgentRow, AgentTopic } from "../clients/pi-roam/shared/agent-row.ts";
import { clockOf } from "../clients/pi-roam/shared/schedule-label.ts";
import { usePresence } from "./held.tsx";
import { ChevronIcon, DoneIcon } from "./icons.tsx";
import { GROUPS, hasTopics, topicsLine } from "./topics-line.ts";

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
  if (!hasTopics(topics)) {
    return null;
  }
  const { list, at } = topics;
  return (
    <section ref={root} className="topics" aria-label="Topics">
      <button
        type="button"
        className="topics-line"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        <b>Topics</b>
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
                aria-label={`Reply about ${topic.title}`}
                onClick={() => onGoOn(topic)}
              >
                Reply
              </button>
            )}
          </div>
        ))}
      </div>
    );
  });
}

/** All of them with room for each, where a press on one goes on with it. */
export function TopicPage({ list, onPick }: { list: ReadonlyArray<AgentTopic>; onPick: GoOn }) {
  return GROUPS.map(({ state, heading }) => {
    const inIt = list.filter((topic) => topic.state === state);
    return inIt.length === 0 ? null : (
      <section key={state} className="topic-group" data-state={state} aria-label={heading}>
        <h3>{heading}</h3>
        {inIt.map((topic) => {
          const words = (
            <>
              <span>{topic.title}</span>
              {topic.note !== undefined && <span className="quiet">{topic.note}</span>}
            </>
          );
          return onPick === undefined ? (
            <div key={topic.title}>{words}</div>
          ) : (
            <button key={topic.title} type="button" onClick={() => onPick(topic)}>
              {words}
            </button>
          );
        })}
      </section>
    );
  });
}
