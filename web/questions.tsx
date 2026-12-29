import { Button } from "@earendil-works/elanor-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { AgentAsk, AgentRow } from "../clients/pi-roam/agent-row.ts";
import { asksLine } from "../clients/pi-roam/whose-move.ts";
import { api } from "./api.ts";
import { ticks } from "./haptics.ts";
import { HeldPress, useHeightMorph, useHeld, usePresence } from "./held.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";

// agent-default (not a user rule): 2026-12-27 — how long an answer can be taken back.
const HOLD_MS = 5000;
const EXIT_MS = 200;

type Reply = { text: string; own: boolean };
const NONE: ReadonlyMap<string, Reply> = new Map();

/**
 * An agent's open questions, each with its options and which one it would take. A lone question is answered by one
 * press; of several, whichever are answered go together, and the others stay open.
 */
export function Questions({
  agent,
  onAnswered,
  leaves = false,
}: {
  agent: AgentRow;
  onAnswered: () => Promise<void>;
  /** Whether they go once answered, so that a line on the page offers to take the answer back. */
  leaves?: boolean;
}) {
  const [picked, setPicked] = useState(NONE);
  const section = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const { presses, sent, problems, press, undo } = useHeld();
  const asks = (agent.asks ?? []).filter(({ id }) => !sent.has(id));
  const key = asks.map(({ id }) => id).join(" ");
  const held = presses.get(key);
  const answersOf = (of: ReadonlyMap<string, Reply>) =>
    asks.flatMap(({ id }) => {
      const text = of.get(id)?.text.trim() ?? "";
      return text === "" ? [] : [{ id, text }];
    });
  const forget = (ids: ReadonlyArray<string>) =>
    setPicked((before) => new Map([...before].filter(([id]) => !ids.includes(id))));
  const answer = (of: ReadonlyMap<string, Reply>) => {
    const answers = answersOf(of);
    const once = crypto.randomUUID();
    press(key, {
      said: answers.map(({ text }) => text).join(" · "),
      ms: HOLD_MS,
      ...(leaves && { about: asksLine(asks) }),
      answers: { agentId: agent.id, ids: answers.map(({ id }) => id), at: Date.now() },
      send: async () => {
        await api.answer(agent.id, answers, once);
        forget(answers.map(({ id }) => id));
        await onAnswered();
      },
    });
  };
  const skip = () => {
    const ids = asks.map(({ id }) => id);
    press(key, {
      said: "Skipped",
      ms: HOLD_MS,
      ...(leaves && { about: asksLine(asks) }),
      answers: { agentId: agent.id, ids, at: Date.now() },
      send: async () => {
        await api.skip(agent.id, ids);
        forget(ids);
        await onAnswered();
      },
    });
  };
  const pick = (id: string, text: string) => {
    const reply = { text, own: false };
    if (asks.length === 1) {
      answer(new Map([[id, reply]]));
    } else {
      const updated = new Map(picked);
      const current = updated.get(id);
      if (current?.text === text && !current.own) {
        updated.delete(id);
      } else {
        updated.set(id, reply);
      }
      setPicked(updated);
    }
  };
  const ready = answersOf(picked).length;
  const isOver = asks.length === 0 || agent.access !== undefined || sent.has(key);
  const isHeld = !isOver && held !== undefined;
  const [prevKey, setPrevKey] = useState(key);
  const [prevHeld, setPrevHeld] = useState(isHeld);
  const [hasSwapped, setSwapped] = useState(false);
  if (key !== prevKey) {
    setPrevKey(key);
    setPrevHeld(isHeld);
    setSwapped(false);
  } else if (prevHeld !== isHeld) {
    setPrevHeld(isHeld);
    setSwapped(true);
  }
  const [lastHeld, setLastHeld] = useState<{ said: string; about: string }>();
  const heldView =
    isHeld && held !== undefined ? { said: held.said, about: asksLine(asks) } : undefined;
  if (
    heldView !== undefined &&
    (lastHeld?.said !== heldView.said || lastHeld.about !== heldView.about)
  ) {
    setLastHeld(heldView);
  } else if (!isOver && !isHeld && lastHeld !== undefined) {
    setLastHeld(undefined);
  }
  const exit = usePresence(!isOver, EXIT_MS);
  const leaving = isOver && exit.mounted ? lastHeld : undefined;
  useHeightMorph(shell, isHeld);
  const write = (id: string, text: string) =>
    setPicked(new Map([...picked, [id, { text, own: true }]]));
  const isBlank = (id: string) => (picked.get(id)?.text.trim() ?? "") === "";
  const next = asks.length === 1 ? asks[0] : asks.find(({ id }) => isBlank(id));
  const isAnswerable = !isOver && held === undefined;
  useOffered(
    isAnswerable
      ? [
          ...(next === undefined
            ? []
            : next.options.map(({ label }, index) => ({
                name: `answer-${index + 1}`,
                label: `Answer: ${label}`,
                run: () => {
                  pick(next.id, label);
                  section.current?.scrollIntoView({ block: "nearest" });
                },
              }))),
          ...(next !== undefined && next.options.length > 0 && picked.get(next.id)?.own !== true
            ? [
                {
                  name: `answer-${next.options.length + 1}`,
                  label: "Answer in your own words",
                  run: () => write(next.id, ""),
                },
              ]
            : []),
          ...(ready > 0
            ? [{ name: "send-answers", label: "Send the answers", run: () => answer(picked) }]
            : []),
          {
            name: "skip-questions",
            label: asks.length === 1 ? "Skip the question" : "Skip the questions",
            run: skip,
          },
        ]
      : [],
  );
  if (isOver) {
    return leaving === undefined ? null : (
      <div className="card-collapse" data-leaving="" aria-hidden="true">
        <div className="card-collapse-inner">
          <div className="approval held-leaving">
            <span>
              <b>{leaving.said}</b> · <span className="quiet">{leaving.about}</span>
            </span>
          </div>
        </div>
      </div>
    );
  }
  const picks = asks.flatMap((ask) =>
    ask.pick === undefined || !isBlank(ask.id)
      ? []
      : [[ask.id, { text: ask.pick, own: false }] as const],
  );
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress press={held} about={asksLine(asks)} onUndo={() => undo(key)} />
      ) : (
        <section
          ref={section}
          className="questions"
          aria-label={asks.length === 1 ? "Question" : "Questions"}
        >
          {asks.map((ask) => (
            <Question
              key={ask.id}
              ask={ask}
              isOnly={asks.length === 1}
              reply={picked.get(ask.id)}
              hasKeys={ask.id === next?.id}
              onPick={(text) => pick(ask.id, text)}
              onWrite={(text) => write(ask.id, text)}
              onSend={() => answer(picked)}
            />
          ))}
          <Notice problem={problems.get(key)} />
          <div className="buttons">
            {asks.length > 1 && (
              <Button ref={ticks} disabled={ready === 0} onClick={() => answer(picked)}>
                {ready === 0
                  ? "Send"
                  : ready === asks.length
                    ? "Send all"
                    : `Send ${ready} of ${asks.length}`}
              </Button>
            )}
            {asks.length > 1 && picks.length > 0 && (
              <Button
                ref={ticks}
                hierarchy="secondary"
                onClick={() => setPicked(new Map([...picked, ...picks]))}
              >
                Take the agent’s picks
              </Button>
            )}
            <button type="button" className="skip" onClick={skip}>
              {asks.length === 1 ? "Skip" : "Skip all"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Question({
  ask: { question, why, options, pick },
  isOnly,
  reply,
  hasKeys,
  onPick,
  onWrite,
  onSend,
}: {
  ask: AgentAsk;
  isOnly: boolean;
  reply: Reply | undefined;
  hasKeys: boolean;
  onPick: (text: string) => void;
  onWrite: (text: string) => void;
  onSend: () => void;
}) {
  const writes = options.length === 0 || reply?.own === true;
  const answer = reply?.text ?? "";
  const input = useRef<HTMLInputElement>(null);
  const wasWriting = useRef(writes);
  useLayoutEffect(() => {
    if (writes && !wasWriting.current) {
      input.current?.focus();
    }
    wasWriting.current = writes;
  }, [writes]);
  return (
    <div className="question" role="group" aria-label={question}>
      <h3>{question}</h3>
      {why !== undefined && <p>{why}</p>}
      <div className="options">
        {options.map(({ label, effect }, index) => (
          <button
            key={label}
            ref={ticks}
            type="button"
            className="option"
            aria-pressed={!writes && answer === label}
            data-pick={label === pick ? "" : undefined}
            onClick={() => onPick(label)}
          >
            <kbd aria-hidden="true">
              {hasKeys ? index + 1 : !writes && answer === label ? "✓" : ""}
            </kbd>
            <span>
              {label}
              {effect !== undefined && <span className="quiet">{effect}</span>}
            </span>
            {label === pick && <span className="pick">agent pick</span>}
          </button>
        ))}
        {options.length > 0 && !writes && (
          <button ref={ticks} type="button" className="option other" onClick={() => onWrite("")}>
            <kbd aria-hidden="true">{hasKeys ? options.length + 1 : ""}</kbd>
            <span>Something else…</span>
          </button>
        )}
      </div>
      {writes && (
        <form
          className="own-words"
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim() !== "") {
              onSend();
            }
          }}
        >
          <input
            type="text"
            aria-label={`Your answer to: ${question}`}
            placeholder="In your words"
            ref={input}
            value={answer}
            onChange={(event) => onWrite(event.target.value)}
          />
          {isOnly && (
            <Button type="submit" disabled={answer.trim() === ""}>
              Send
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
