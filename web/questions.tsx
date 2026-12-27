import { Button } from "@earendil-works/elanor-react";
import { useRef, useState } from "react";
import type { AgentAsk, AgentRow } from "../clients/pi-roam/agent-row.ts";
import { asksLine } from "../clients/pi-roam/whose-move.ts";
import { api } from "./api.ts";
import { HeldPress, useHeld } from "./held.tsx";
import { KeyHint } from "./keys.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";

// agent-default (not a user rule): 2026-12-27 — how long an answer can be taken back.
const HOLD_MS = 5000;

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * An agent's open questions, each with its options and which one it would take. A lone question is answered by one
 * press; of several, whichever are answered go together, and the others stay open.
 */
export function Questions({
  agent,
  isBrief = false,
  onAnswered,
}: {
  agent: AgentRow;
  /** Under the agent's row in the list, which says a lone question already. */
  isBrief?: boolean;
  onAnswered: () => Promise<void>;
}) {
  const [picked, setPicked] = useState(NONE);
  const [isOpen, setOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const { presses, sent, problems, press, undo } = useHeld();
  const asks = (agent.asks ?? []).filter(({ id }) => !sent.has(id));
  const key = asks.map(({ id }) => id).join(" ");
  const held = presses.get(key);
  const answersOf = (of: ReadonlyMap<string, string>) =>
    asks.flatMap(({ id }) => {
      const text = of.get(id)?.trim() ?? "";
      return text === "" ? [] : [{ id, text }];
    });
  const answer = (of: ReadonlyMap<string, string>) => {
    const answers = answersOf(of);
    const once = crypto.randomUUID();
    press(key, {
      said: answers.map(({ text }) => text).join(" · "),
      ms: HOLD_MS,
      send: async () => {
        await api.answer(agent.id, answers, once);
        setPicked(NONE);
        await onAnswered();
      },
    });
  };
  const pick = (id: string, text: string) => {
    const next = new Map([...picked, [id, picked.get(id) === text ? "" : text]]);
    if (asks.length === 1) {
      answer(new Map([[id, text]]));
    } else {
      setPicked(next);
    }
  };
  const ready = answersOf(picked).length;
  const isOver = asks.length === 0 || agent.access !== undefined || sent.has(key);
  const next = asks.find(({ id }) => (picked.get(id) ?? "") === "");
  const isAnswerable = !isOver && !isBrief && held === undefined;
  useOffered(
    isAnswerable
      ? [
          ...(next?.options ?? []).map(({ label }, index) => ({
            name: `answer-${index + 1}`,
            label: `Answer: ${label}`,
            run: () => {
              pick(next?.id ?? "", label);
              section.current?.scrollIntoView({ block: "nearest" });
            },
          })),
          ...(ready > 0
            ? [{ name: "send-answers", label: "Send the answers", run: () => answer(picked) }]
            : []),
        ]
      : [],
  );
  if (isOver) {
    return null;
  }
  if (held !== undefined) {
    return <HeldPress press={held} about={asksLine(asks)} onUndo={() => undo(key)} />;
  }
  if (isBrief && asks.length > 1 && !isOpen) {
    return (
      <section className="questions" data-brief="">
        <div className="options">
          <button type="button" className="option" onClick={() => setOpen(true)}>
            Answer {asks.length} questions
          </button>
        </div>
      </section>
    );
  }
  const picks = asks.flatMap((ask) =>
    ask.pick === undefined ? [] : [[ask.id, ask.pick] as const],
  );
  return (
    <section
      ref={section}
      className="questions"
      data-brief={isBrief ? "" : undefined}
      aria-label={asks.length === 1 ? "Question" : "Questions"}
    >
      {asks.map((ask, index) => (
        <Question
          key={ask.id}
          ask={ask}
          number={asks.length > 1 ? index + 1 : undefined}
          isSaid={isBrief && asks.length === 1}
          isBrief={isBrief}
          hasKeys={isAnswerable && ask.id === next?.id}
          answer={picked.get(ask.id) ?? ""}
          onPick={(text) => pick(ask.id, text)}
          onWrite={(text) => setPicked(new Map([...picked, [ask.id, text]]))}
          onSend={() => answer(picked)}
        />
      ))}
      <Notice problem={problems.get(key)} />
      {asks.length > 1 && (
        <div className="buttons">
          <Button disabled={ready === 0} onClick={() => answer(picked)}>
            {ready === 0
              ? "Send"
              : ready === asks.length
                ? "Send all"
                : `Send ${ready} of ${asks.length}`}
          </Button>
          {picks.length > 0 && (
            <Button
              hierarchy="secondary"
              onClick={() =>
                setPicked(new Map([...picks, ...[...picked].filter(([, text]) => text !== "")]))
              }
            >
              Take the agent’s picks
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Question({
  ask: { question, why, options, pick },
  number,
  isSaid,
  isBrief,
  hasKeys,
  answer,
  onPick,
  onWrite,
  onSend,
}: {
  ask: AgentAsk;
  number: number | undefined;
  isSaid: boolean;
  isBrief: boolean;
  /** Whether a number alone picks one of its answers. */
  hasKeys: boolean;
  answer: string;
  onPick: (text: string) => void;
  onWrite: (text: string) => void;
  onSend: () => void;
}) {
  const [writes, setWrites] = useState(options.length === 0);
  return (
    <div className="question" role="group" aria-label={question}>
      {!isSaid && (
        <h3>
          {number !== undefined && <span className="quiet">{number}</span>} {question}
        </h3>
      )}
      {why !== undefined && !isBrief && <p>{why}</p>}
      <div className="options">
        {options.map(({ label, effect }, index) => (
          <button
            key={label}
            type="button"
            className="option"
            aria-pressed={answer === label}
            data-pick={label === pick ? "" : undefined}
            onClick={() => {
              setWrites(false);
              onPick(label);
            }}
          >
            <span>
              {label}
              {label === pick && <span className="pick">agent pick</span>}
              {hasKeys && <KeyHint name={`answer-${index + 1}`} />}
            </span>
            {effect !== undefined && !isBrief && <span className="quiet">{effect}</span>}
          </button>
        ))}
        {options.length > 0 && !writes && (
          <button type="button" className="option other" onClick={() => setWrites(true)}>
            Other…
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
            autoFocus={options.length > 0}
            value={options.some(({ label }) => label === answer) ? "" : answer}
            onChange={(event) => onWrite(event.target.value)}
          />
          {number === undefined && (
            <Button type="submit" disabled={answer.trim() === ""}>
              Send
            </Button>
          )}
        </form>
      )}
    </div>
  );
}
