import { Button } from "@earendil-works/elanor-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AgentAsk, AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { asksLine } from "../clients/pi-roam/shared/whose-move.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { api } from "./api.ts";
import { Thumb, Views } from "./decision.tsx";
import { ticks } from "./haptics.ts";
import { HeldPress, HOLD_MS, useHeightMorph, useHeld, usePresence } from "./held.tsx";
import { BackIcon, ChevronIcon, DoneIcon, PenIcon } from "./icons.tsx";
import { useOffered } from "./offered.ts";
import { forgetReplies, useReplies } from "./replies-kept.ts";
import type { Reply } from "./replies-kept.ts";
import { asksSignIn, ConnectCard } from "./connect-card.tsx";
import { asksToFill, FillCard } from "./fill-card.tsx";
import { asksSecret, SecretCard } from "./secret-card.tsx";
import { askedOf, firstOf, hasShown, isWeighed, shownFor, withWords } from "./shown.ts";

const EXIT_MS = 200;

/** A question and the option its owner wants to say more about. */
export type AboutAsk = { id: string; question: string; option: string };

type OpenQuestions = {
  agent: AgentRow;
  onAnswered: () => Promise<void>;
  /** Whether they go once answered, so that a line on the page offers to take the answer back. */
  leaves?: boolean;
  /** What the agent sent last, for a lone question that doesn't say what it is about. */
  sent?: TimelineFile | undefined;
  /** Puts an option in the message box, to be sent with more words. */
  onWords?: ((about: AboutAsk) => void) | undefined;
  /** Whether the message box right under them answers in other words, so that they offer no field of their own for that. */
  hasReplyBelow?: boolean;
};

/** An agent's open questions: the secrets and sign-ins it asks for, each on a card of its own, and the others together. */
export function Questions(props: OpenQuestions) {
  const { agent, onAnswered, leaves = false } = props;
  const asks = agent.asks ?? [];
  const own = agent.access === undefined ? asks : [];
  const choices = asks.filter((ask) => !asksSecret(ask) && !asksSignIn(ask) && !asksToFill(ask));
  const { answers, presses, undo } = useHeld();
  const group = choices.map(({ id }) => id).join(" ");
  const current = presses.get(group)?.answers;
  const pending = new Set(
    answers.flatMap((one) => (one.agentId === agent.id && one !== current ? one.ids : [])),
  );
  return (
    <>
      {own.filter(asksSecret).map((ask) => (
        <SecretCard key={ask.id} agent={agent} ask={ask} onAnswered={onAnswered} leaves={leaves} />
      ))}
      {own.filter(asksSignIn).map((ask) => (
        <ConnectCard key={ask.id} agent={agent} ask={ask} onAnswered={onAnswered} leaves={leaves} />
      ))}
      {own.filter(asksToFill).map((ask) => (
        <FillCard key={ask.id} agent={agent} ask={ask} onAnswered={onAnswered} leaves={leaves} />
      ))}
      {!leaves &&
        agent.access === undefined &&
        [...presses].map(([key, press]) => {
          const batch = press.answers;
          if (batch === undefined || batch.agentId !== agent.id || batch === current) {
            return null;
          }
          const stillOpen = choices.filter(({ id }) => batch.ids.includes(id));
          return stillOpen.length === 0 ? null : (
            <HeldPress
              key={key}
              press={press}
              about={asksLine(stillOpen)}
              onUndo={() => undo(key)}
            />
          );
        })}
      <Choices {...props} agent={{ ...agent, asks: choices }} pending={pending} />
    </>
  );
}

/**
 * Questions, each with its options and which one the agent would take. A lone question is answered by one
 * press; of several, whichever are answered go together, and the others stay open. Those with something to look at are
 * asked one after another, and one that was skipped is closed.
 */
function Choices({
  agent,
  onAnswered,
  leaves = false,
  sent: lastSent,
  onWords,
  hasReplyBelow = false,
  pending,
}: OpenQuestions & { pending: ReadonlySet<string> }) {
  const { replies, change } = useReplies(
    agent.id,
    (agent.asks ?? []).map(({ id }) => id),
  );
  const picked: ReadonlyMap<string, Reply> = new Map(Object.entries(replies.picked));
  const setPicked = (next: ReadonlyMap<string, Reply>) =>
    change((before) => ({ ...before, picked: Object.fromEntries(next) }));
  const section = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const { presses, sent, press, undo } = useHeld();
  const open = (agent.asks ?? []).filter(({ id }) => !pending.has(id));
  const [lone] = open;
  const isGuess =
    open.length === 1 && lone !== undefined && !hasShown(lone) && lastSent !== undefined;
  const asks = isGuess ? [{ ...lone, shows: lastSent }] : open;
  const isPaged = asks.some(hasShown);
  const key = asks.map(({ id }) => id).join(" ");
  const held = presses.get(key);
  const answersOf = (of: ReadonlyMap<string, Reply>) =>
    asks.flatMap(({ id }) => {
      const text = of.get(id)?.text.trim() ?? "";
      return text === "" ? [] : [{ id, text }];
    });
  const answer = (of: ReadonlyMap<string, Reply>, closes: ReadonlyArray<string> = []) => {
    const answers = answersOf(of);
    const once = crypto.randomUUID();
    press(key, {
      said: answers.map(({ text }) => text).join(" · "),
      ms: HOLD_MS,
      ...(leaves && { about: asksLine(asks) }),
      answers: {
        agentId: agent.id,
        ids: [...answers.map(({ id }) => id), ...closes],
        at: Date.now(),
      },
      send: async () => {
        if (closes.length > 0) {
          await api.skip(agent.id, closes);
        }
        await api.answer(agent.id, answers, once);
        forgetReplies(agent.id, [...answers.map(({ id }) => id), ...closes]);
        void onAnswered();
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
        forgetReplies(agent.id, ids);
        void onAnswered();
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
  const at = Math.max(
    asks.findIndex(({ id }) => id === replies.at),
    0,
  );
  const goTo = (index: number) => {
    const to = asks[index];
    if (to !== undefined) {
      change((before) => ({ ...before, at: to.id }));
    }
  };
  const goOn = (id: string, reply: Reply | undefined) => {
    const updated = new Map(picked);
    if (reply === undefined) {
      updated.delete(id);
    } else {
      updated.set(id, reply);
    }
    setPicked(updated);
    if (at < asks.length - 1) {
      goTo(at + 1);
      return;
    }
    const answered = new Set(answersOf(updated).map((one) => one.id));
    if (answered.size === 0) {
      skip();
    } else {
      answer(
        updated,
        asks.flatMap((one) => (answered.has(one.id) ? [] : [one.id])),
      );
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
  const now = isPaged ? asks[at] : undefined;
  const look = now === undefined ? 0 : (replies.looks[now.id] ?? firstOf(now));
  const lookAt = (id: string, index: number) =>
    change((before) => ({ ...before, looks: { ...before.looks, [id]: index } }));
  const say = (id: string, text: string | undefined) =>
    change((before) => {
      const { [id]: _, ...others } = before.words;
      return { ...before, words: text === undefined ? others : { ...others, [id]: text } };
    });
  const next =
    now !== undefined ? now : asks.length === 1 ? asks[0] : asks.find(({ id }) => isBlank(id));
  const weighed = now !== undefined && isWeighed(now) ? now : undefined;
  const isAnswerable = !isOver && held === undefined;
  const chosen = weighed?.options[look];
  const choose = () => {
    if (weighed !== undefined && chosen !== undefined) {
      const text = withWords(chosen.label, replies.words[weighed.id] ?? "");
      goOn(weighed.id, { text, own: text !== chosen.label });
    }
  };
  const pass = (id: string) => {
    say(id, undefined);
    goOn(id, undefined);
  };
  const atId = now?.id;
  const wasAt = useRef(atId);
  useLayoutEffect(() => {
    if (wasAt.current !== undefined && atId !== undefined && wasAt.current !== atId) {
      section.current?.scrollIntoView({ block: "start" });
    }
    wasAt.current = atId;
  }, [atId]);
  const reply = (ask: AgentAsk, text: string) =>
    now === undefined ? pick(ask.id, text) : goOn(ask.id, { text, own: false });
  useOffered(
    !isAnswerable
      ? []
      : weighed !== undefined
        ? [
            ...weighed.options.map(({ label }, index) => ({
              name: `answer-${index + 1}`,
              label: `Look at: ${label}`,
              run: () => lookAt(weighed.id, index),
            })),
            ...(chosen === undefined
              ? []
              : [{ name: "send-answers", label: `Choose: ${chosen.label}`, run: choose }]),
            {
              name: "skip-questions",
              label: "Skip the question",
              run: () => pass(weighed.id),
            },
          ]
        : [
            ...(next === undefined
              ? []
              : next.options.map(({ label }, index) => ({
                  name: `answer-${index + 1}`,
                  label: `Answer: ${label}`,
                  run: () => {
                    reply(next, label);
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
              label: asks.length === 1 || isPaged ? "Skip the question" : "Skip the questions",
              run: () => (now === undefined ? skip() : goOn(now.id, undefined)),
            },
          ],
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
  const chosenOnes = asks.flatMap((ask) => {
    const text = picked.get(ask.id)?.text;
    const shown = text === undefined ? undefined : shownFor(askedOf(ask), text);
    return shown === undefined
      ? []
      : [
          <Thumb
            key={ask.id}
            options={[{ label: shown.label, shows: shown.file }]}
            chosen={shown.label}
          />,
        ];
  });
  return (
    <div ref={shell} className="card-morph" data-swapped={hasSwapped ? "" : undefined}>
      {held !== undefined ? (
        <HeldPress
          press={held}
          about={asksLine(asks)}
          then={setOffBy(asks, held.said)}
          onUndo={() => undo(key)}
        >
          {chosenOnes.length > 0 ? chosenOnes : undefined}
        </HeldPress>
      ) : (
        <section
          ref={section}
          className="questions"
          aria-label={asks.length === 1 ? "Question" : "Questions"}
        >
          {now !== undefined && (
            <Paged
              key={`${key}/${now.id}`}
              ask={now}
              note={isGuess ? lastSent?.note : undefined}
              at={at}
              count={asks.length}
              look={look}
              reply={picked.get(now.id)}
              before={asks.slice(0, at).flatMap(({ id, question }, index) => {
                const text = picked.get(id)?.text.trim() ?? "";
                return text === "" ? [] : [{ index, question, text }];
              })}
              words={replies.words[now.id]}
              onTurn={goTo}
              onLook={(index) => lookAt(now.id, index)}
              onChoose={choose}
              onPick={(text) => reply(now, text)}
              onWrite={(text) => write(now.id, text)}
              onWords={(text) => say(now.id, text)}
              onSend={(text) => goOn(now.id, { text, own: true })}
              onSkip={() => pass(now.id)}
              onMore={asks.length === 1 ? onWords : undefined}
              offersWords={!hasReplyBelow}
            />
          )}
          {(isPaged ? [] : asks).map((ask) => (
            <Question
              key={`${ask.id}/${asks.length === 1}`}
              ask={ask}
              isOnly={asks.length === 1}
              offersWords={!hasReplyBelow}
              reply={picked.get(ask.id)}
              hasKeys={ask.id === next?.id}
              onPick={(text) => pick(ask.id, text)}
              onWrite={(text) => write(ask.id, text)}
              onSend={() => answer(picked)}
            />
          ))}
          {!isPaged && (
            <div key={key} className="buttons">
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
                  Use the agent’s picks
                </Button>
              )}
              <button type="button" className="skip" onClick={skip}>
                {asks.length === 1 ? "Skip" : "Skip all"}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

type Kept = { index: number; question: string; text: string };

/** One of the questions that have something to look at, with the answers so far, each with the way back to it. */
function Paged({
  ask,
  note,
  at,
  count,
  look,
  reply,
  before,
  words,
  onTurn,
  onLook,
  onChoose,
  onPick,
  onWrite,
  onWords,
  onSend,
  onSkip,
  onMore,
  offersWords,
}: {
  ask: AgentAsk;
  note: string | undefined;
  at: number;
  count: number;
  look: number;
  reply: Reply | undefined;
  before: ReadonlyArray<Kept>;
  /** What is written about the option that is looked at; undefined while nothing is. */
  words: string | undefined;
  onTurn: (index: number) => void;
  onLook: (index: number) => void;
  onChoose: () => void;
  onPick: (text: string) => void;
  onWrite: (text: string) => void;
  onWords: (text: string | undefined) => void;
  onSend: (text: string) => void;
  onSkip: () => void;
  onMore: ((about: AboutAsk) => void) | undefined;
  offersWords: boolean;
}) {
  const send = at < count - 1 ? "Next" : "Send";
  const step = count > 1 && (
    <div className="stepline">
      <span className="place-of">
        {at > 0 && (
          <button type="button" aria-label="Previous question" onClick={() => onTurn(at - 1)}>
            <BackIcon />
          </button>
        )}
        Question {at + 1} of {count}
      </span>
      {before.length > 0 && (
        <ul className="so-far" aria-label="Your answers so far">
          {before.map(({ index, question, text }) => (
            <li key={index}>
              <button
                type="button"
                aria-label={`Change your answer to: ${question}`}
                onClick={() => onTurn(index)}
              >
                <DoneIcon />
                <span>{text}</span>
                <span className="quiet">Change</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
  if (isWeighed(ask)) {
    return (
      <>
        {step}
        <Weighed
          ask={ask}
          look={look}
          reply={reply}
          words={words}
          send={send}
          onLook={onLook}
          onChoose={onChoose}
          onWords={onWords}
          onSkip={onSkip}
          onMore={onMore}
        />
      </>
    );
  }
  return (
    <>
      {step}
      <Question
        ask={ask}
        isOnly
        offersWords={offersWords}
        reply={reply}
        hasKeys
        send={send}
        onPick={onPick}
        onWrite={onWrite}
        onSend={() => onSend(reply?.text ?? "")}
      >
        {ask.shows !== undefined && (
          <Views
            options={[{ label: note ?? ask.question, shows: ask.shows }]}
            look={0}
            onLook={() => {}}
          >
            {note !== undefined && <p className="view-note">{note}</p>}
          </Views>
        )}
      </Question>
      <div className="buttons">
        <button type="button" className="skip" onClick={onSkip}>
          Skip
        </button>
      </div>
    </>
  );
}

/** A question whose options are looked at one by one. */
function Weighed({
  ask: { id, question, why, options, pick },
  look,
  reply,
  words,
  send,
  onLook,
  onChoose,
  onWords,
  onSkip,
  onMore,
}: {
  ask: AgentAsk;
  look: number;
  /** What was chosen, when its owner came back to it. */
  reply: Reply | undefined;
  words: string | undefined;
  send: string;
  onLook: (index: number) => void;
  onChoose: () => void;
  onWords: (text: string | undefined) => void;
  onSkip: () => void;
  onMore: ((about: AboutAsk) => void) | undefined;
}) {
  /** What was written when the field was closed, for when it opens again. */
  const [closed, setClosed] = useState<string>();
  const label = options[look]?.label ?? "";
  const isWriting = words !== undefined;
  const picked = options.find((one) => one.label === pick);
  const isWhyOfPick = picked !== undefined && picked.about === undefined;
  return (
    <div className="question weighed" role="group" aria-label={question}>
      <h3>{question}</h3>
      {why !== undefined && !isWhyOfPick && <p>{why}</p>}
      <Views options={options} look={look} onLook={onLook} onChoose={onChoose} />
      <div className="says" aria-live="polite">
        {options.map((option, index) => (
          <div key={option.label} aria-hidden={index !== look}>
            <span className="named">
              <b>{option.label}</b>
              {reply?.text === withWords(option.label, words ?? "") ? (
                <span className="pick">your answer</span>
              ) : (
                option === picked && <span className="pick">agent pick</span>
              )}
            </span>
            <Weighing
              about={option.about ?? (option === picked && isWhyOfPick ? why : undefined)}
              against={option.against}
            />
            {option.effect !== undefined && <span className="then">{option.effect}</span>}
          </div>
        ))}
      </div>
      {isWriting && (
        <form
          className="own-words"
          onSubmit={(event) => {
            event.preventDefault();
            onChoose();
          }}
        >
          <label>
            <span className="quiet">{label}, but…</span>
            <textarea
              aria-label={`More about: ${label}`}
              rows={1}
              enterKeyHint={send === "Next" ? "next" : "send"}
              ref={closed === undefined ? undefined : focusOnce}
              value={words}
              onChange={(event) => onWords(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (words.trim() !== "") {
                    event.currentTarget.form?.requestSubmit();
                  }
                }
              }}
            />
          </label>
          <Button ref={ticks} type="submit" disabled={words.trim() === ""}>
            {send}
          </Button>
        </form>
      )}
      <div className="buttons">
        <button type="button" className="skip" onClick={onSkip}>
          Skip
        </button>
        {(words ?? "").trim() === "" && (
          <button ref={ticks} type="button" className="choose" onClick={onChoose}>
            Choose this
          </button>
        )}
        <button
          type="button"
          className="more-words"
          aria-label={isWriting ? "Choose without a comment" : "Choose and add a comment"}
          aria-expanded={onMore === undefined ? isWriting : undefined}
          onClick={() => {
            if (onMore === undefined) {
              setClosed(words ?? "");
              onWords(isWriting ? undefined : (closed ?? ""));
            } else {
              onMore({ id, question, option: label });
            }
          }}
        >
          <PenIcon />
        </button>
      </div>
    </div>
  );
}

const focusOnce = (field: HTMLElement | null) => field?.focus();

function Question({
  ask: { question, why, options, pick },
  children,
  isOnly,
  offersWords = true,
  reply,
  hasKeys,
  send = "Send",
  onPick,
  onWrite,
  onSend,
}: {
  ask: AgentAsk;
  /** What it is about, above its options. */
  children?: ReactNode;
  isOnly: boolean;
  /** Whether "Something else…" is among its options. */
  offersWords?: boolean;
  reply: Reply | undefined;
  hasKeys: boolean;
  send?: string;
  onPick: (text: string) => void;
  onWrite: (text: string) => void;
  onSend: () => void;
}) {
  const writes = options.length === 0 || reply?.own === true;
  const answer = reply?.text ?? "";
  const [told, setTold] = useState<ReadonlySet<string>>(new Set());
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
      {children}
      <div className="options">
        {options.map(({ label, about, against, effect }, index) => {
          const isWeighed = about !== undefined || against !== undefined;
          const isTold = !isWeighed || told.has(label);
          return (
            <div key={label} className="option-row">
              <button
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
                <span className="words">
                  <span className="named">
                    <b>{label}</b>
                    {label === pick && <span className="pick">agent pick</span>}
                  </span>
                  <Weighing about={about} against={against} />
                  {effect !== undefined && isTold && <span className="then">{effect}</span>}
                </span>
              </button>
              {effect !== undefined && isWeighed && (
                <button
                  type="button"
                  className="tells"
                  aria-label={`What happens next: ${label}`}
                  aria-expanded={told.has(label)}
                  onClick={() =>
                    setTold(
                      told.has(label)
                        ? new Set([...told].filter((one) => one !== label))
                        : new Set([...told, label]),
                    )
                  }
                >
                  <ChevronIcon />
                </button>
              )}
            </div>
          );
        })}
        {options.length > 0 && !writes && offersWords && (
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
            placeholder="In your own words"
            ref={input}
            value={answer}
            onChange={(event) => onWrite(event.target.value)}
          />
          {isOnly && (
            <Button type="submit" disabled={answer.trim() === ""}>
              {send}
            </Button>
          )}
        </form>
      )}
    </div>
  );
}

/** What speaks for an option and what against it, each on a line of its own once both are said. */
function Weighing({ about, against }: { about: string | undefined; against: string | undefined }) {
  return (
    <>
      {about !== undefined && (
        <span className="for" data-marked={against === undefined ? undefined : ""}>
          {about}
        </span>
      )}
      {against !== undefined && (
        <span className="against">
          <span className="sr-only">Downside: </span>
          {against}
        </span>
      )}
    </>
  );
}

/** What the answer that is on its way sets off, where it is one of the options of a lone question. */
function setOffBy(asks: ReadonlyArray<AgentAsk>, said: string): string | undefined {
  const [ask, ...others] = asks;
  return others.length > 0 ? undefined : ask?.options.find(({ label }) => label === said)?.effect;
}
