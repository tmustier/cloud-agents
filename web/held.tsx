import { Button } from "@earendil-works/elanor-react";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { HABITS } from "./habits/enabled.ts";
import { onMoved, useNow } from "./hooks.ts";
import { note } from "./note.ts";
import {
  commitAction,
  failAction,
  holdAction,
  isListTarget,
  markActionSettled,
  OTHER_TARGET,
  settleAction,
  undoAction,
} from "./held-machine.ts";
import type { HeldAction, HeldTarget, Press } from "./held-machine.ts";

import { CloseIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";
import { isStarting } from "./starting.ts";

import type { PendingAnswer } from "./list-motion.ts";
import { Stillness } from "./still.ts";

export type { HeldAction, HeldTarget, Press } from "./held-machine.ts";

type ToPress = {
  said: string;
  about?: string;
  ms: number;
  answers?: PendingAnswer;
  target?: HeldTarget;
  send: () => Promise<void>;
};
type Timed = Press & { send: () => Promise<void>; timer: ReturnType<typeof setTimeout> };

type Failed = Problem & { retry?: { work: () => Promise<void>; target: HeldTarget } };

type Held = {
  actions: ReadonlyMap<string, HeldAction>;
  presses: ReadonlyMap<string, Press>;
  /** Sent, and maybe not in the list yet. */
  sent: ReadonlySet<string>;
  problems: ReadonlyMap<string, Problem>;
  sending: ReadonlySet<string>;
  answered: (key: string, answer?: PendingAnswer) => void;
  /** Answers held in their undo window or in flight to the Worker. */
  answers: ReadonlyArray<PendingAnswer>;
  /** Sends once `ms` are over in which it can be taken back. With `about`, a line on the page says so meanwhile. */
  press: (key: string, of: ToPress) => void;
  /** Sends what is as final as any message, with no time to take it back. */
  sendAtOnce: (key: string, work: () => Promise<void>) => Promise<void>;
  /** Whether this cancelled a press before dispatch. */
  undo: (key: string) => boolean;
  /** Sends it now, without the rest of the time in which it could be taken back. */
  sendNow: (key: string) => Promise<void>;
  report: (result: string | Problem) => void;
};

export const HOLD_MS = HABITS.undoMs;

const REPORT = "report ";

const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");

export const prefersReducedMotion = (): boolean => REDUCED_MOTION.matches;

/** Keeps an element mounted for `ms` after `open` turns false so exit CSS transitions can run. */
export function usePresence(open: boolean, ms: number) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) {
      setShown(false);
      if (prefersReducedMotion() || ms <= 0) {
        setMounted(false);
      }
    } else if (prefersReducedMotion()) {
      setShown(true);
    }
  }
  // The timer of a close can fire before an opening is drawn.
  if (open && !mounted) {
    setMounted(true);
  }
  // React may let a frame come between a commit and the cleanup of its passive effects, but none before that of these.
  useLayoutEffect(() => {
    if (open) {
      if (shown) {
        return undefined;
      }
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setShown(true));
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!mounted) {
      return undefined;
    }
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [open, shown, mounted, ms]);
  return { mounted, shown };
}

const scrollerOf = (element: HTMLElement): HTMLElement | undefined => {
  let around = element.parentElement;
  while (around !== null && !/auto|scroll/.test(getComputedStyle(around).overflowY)) {
    around = around.parentElement;
  }
  return around ?? undefined;
};

/** Glides an element's block size via WAAPI whenever `state` flips between layouts of different height. */
export function useHeightMorph(ref: RefObject<HTMLElement | null>, state: unknown): void {
  const last = useRef<{ state: unknown; height: number }>({ state, height: 0 });
  const active = useRef<Animation | undefined>(undefined);
  useEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") {
      return () => active.current?.cancel();
    }
    const observer = new ResizeObserver((entries) => {
      if (active.current !== undefined) {
        return;
      }
      const entry = entries[0];
      const box = entry?.borderBoxSize?.[0]?.blockSize;
      const height = box !== undefined && box > 0 ? box : element.getBoundingClientRect().height;
      last.current = { state: last.current.state, height };
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      active.current?.cancel();
    };
  }, [ref]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) {
      active.current?.cancel();
      active.current = undefined;
      last.current = { state, height: 0 };
      return;
    }
    const prev = last.current;
    if (prev.state === state) {
      if (prev.height === 0 && active.current === undefined) {
        last.current = { state, height: element.getBoundingClientRect().height };
      }
      return;
    }
    let fromHeight = prev.height;
    if (active.current !== undefined) {
      fromHeight = element.getBoundingClientRect().height;
      active.current.cancel();
      active.current = undefined;
    }
    const nextHeight = element.getBoundingClientRect().height;
    last.current = { state, height: nextHeight };
    if (fromHeight <= 0 || Math.abs(fromHeight - nextHeight) <= 2 || prefersReducedMotion()) {
      return;
    }
    const scroller = scrollerOf(element);
    // To measure the smaller one pulls a page that is at its end up at once; it is to follow as the card shrinks.
    const wasPulled =
      scroller !== undefined &&
      nextHeight < fromHeight &&
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1;
    const animation = element.animate(
      [
        { blockSize: `${fromHeight}px`, overflow: "hidden" },
        { blockSize: `${nextHeight}px`, overflow: "hidden" },
      ],
      { duration: 240, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "backwards" },
    );
    active.current = animation;
    if (wasPulled) {
      scroller.scrollTop = scroller.scrollHeight;
    }
    const clear = () => {
      if (active.current === animation) {
        active.current = undefined;
      }
    };
    animation.addEventListener("finish", clear, { once: true });
    animation.addEventListener("cancel", clear, { once: true });
  });
}

function spawnToastGhost(element: HTMLElement | null, dx = 0, dy = 8): void {
  if (element === null || prefersReducedMotion()) {
    return;
  }
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
    return;
  }
  const clone = document.createElement("div");
  clone.className = "toast-ghost";
  clone.setAttribute("aria-hidden", "true");
  clone.inert = true;
  clone.append(...[...element.childNodes].map((child) => child.cloneNode(true)));
  clone.style.left = `${rect.left}px`;
  clone.style.top = `${rect.top}px`;
  clone.style.width = `${rect.width}px`;
  clone.style.height = `${rect.height}px`;
  clone.style.translate = "0 0";
  document.body.append(clone);
  const animation = clone.animate(
    [
      { opacity: 1, translate: "0 0", scale: "1" },
      { opacity: 0, translate: `${dx}px ${dy}px`, scale: "0.96" },
    ],
    { duration: 160, easing: "cubic-bezier(0.33, 1, 0.68, 1)", fill: "forwards" },
  );
  const cleanup = () => clone.remove();
  animation.addEventListener("finish", cleanup, { once: true });
  animation.addEventListener("cancel", cleanup, { once: true });
}

export function CountdownBar({ ms, until }: { ms: number; until: number }) {
  const [initial] = useState(() => {
    const left = Math.max(0, until - Date.now());
    return {
      left,
      from: ms > 0 ? Math.min(1, left / ms) : 0,
    };
  });
  if (initial.left <= 0 || initial.from <= 0) {
    return null;
  }
  const style: CSSProperties & { "--countdown-from": string } = {
    animationDuration: `${initial.left}ms`,
    "--countdown-from": String(initial.from),
  };
  return <span className="countdown" style={style} aria-hidden="true" />;
}

const HeldContext = createContext<Held | undefined>(undefined);

function without<T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> {
  return new Map([...map].filter(([other]) => other !== key));
}

/**
 * Whether the place that the problem names is on screen, which has it from there. New agent covers the list, which
 * keeps a task that wasn’t sent: the next one is written there, and nothing is to lie over it.
 */
const isOpen = ({ opens }: Failed): boolean =>
  opens === location.pathname ||
  (location.pathname === "/new" && opens !== undefined && isStarting(opens.replace("/a/", "")));

/** Holds presses for the whole page, so that one outlasts the view it was made in. */
export function HeldPresses({ children }: { children: React.ReactNode }) {
  const [actions, setActions] = useState<ReadonlyMap<string, HeldAction>>(() => new Map());
  const [problems, setProblems] = useState<ReadonlyMap<string, Failed>>(() => new Map());
  const [result, setResult] = useState<{ notice: string }>();
  const dismissResult = useCallback(() => {
    setResult((current) => (current === result ? undefined : current));
  }, [result]);
  useEffect(() => {
    if (result !== undefined) {
      // agent-default (not a user rule): 2026-12-28 — as long as the adjacent Undo for Archive.
      const timer = setTimeout(dismissResult, 5000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [result, dismissResult]);
  const timed = useRef(new Map<string, Timed>());
  const deliveries = useRef(new Map<string, Promise<void>>());

  const cancelTimer = useCallback((key: string): boolean => {
    clearTimeout(timed.current.get(key)?.timer);
    return timed.current.delete(key);
  }, []);

  const undo = useCallback(
    (key: string) => {
      const cancelled = cancelTimer(key);
      if (cancelled) {
        note("took back");
        setActions((before) => undoAction(before, key, Date.now()).actions);
      }
      setProblems((before) => (before.has(key) ? without(before, key) : before));
      return cancelled;
    },
    [cancelTimer],
  );

  useEffect(
    () =>
      onMoved(() => {
        setProblems((before) =>
          [...before.values()].some(isOpen)
            ? new Map([...before].filter(([, problem]) => !isOpen(problem)))
            : before,
        );
      }),
    [],
  );

  const report = useCallback((problem: string | Problem) => {
    if (typeof problem === "string") {
      setResult({ notice: problem });
      return;
    }
    const key = `${REPORT}${crypto.randomUUID()}`;
    setProblems((before) => new Map([...before, [key, problem]]));
  }, []);

  const answered = useCallback(
    (key: string, answer?: PendingAnswer) => {
      cancelTimer(key);
      setProblems((before) => (before.has(key) ? without(before, key) : before));
      setActions((before) => markActionSettled(before, key, answer, Date.now()));
    },
    [cancelTimer],
  );

  const deliver = useCallback(
    async (
      key: string,
      work: () => Promise<void>,
      answering?: PendingAnswer,
      target: HeldTarget = OTHER_TARGET,
    ) => {
      const sentAlready = deliveries.current.get(key);
      if (sentAlready !== undefined) {
        await sentAlready;
        return;
      }
      const done = Promise.withResolvers<void>();
      deliveries.current.set(key, done.promise);
      const held = timed.current.get(key);
      const resolvedTarget = target.kind !== "other" ? target : (held?.target ?? OTHER_TARGET);
      cancelTimer(key);
      setProblems((before) => (before.has(key) ? without(before, key) : before));
      setActions((before) => commitAction(before, key, resolvedTarget, answering, Date.now()));
      try {
        await work();
        if (isListTarget(resolvedTarget)) {
          deliveries.current.delete(key);
        }
        setActions((before) => settleAction(before, key, Date.now()));
      } catch (error) {
        const failed: Failed = problemOf(error);
        if (resolvedTarget.kind === "later") {
          failed.retry = { work, target: resolvedTarget };
        }
        deliveries.current.delete(key);
        setProblems((before) => new Map([...before, [key, failed]]));
        setActions((before) => failAction(before, key));
      } finally {
        done.resolve();
      }
    },
    [cancelTimer],
  );

  const send = useCallback(
    async (key: string) => {
      const one = timed.current.get(key);
      if (one !== undefined) {
        await deliver(key, one.send, one.answers, one.target);
      } else {
        await deliveries.current.get(key);
      }
    },
    [deliver],
  );

  const press = useCallback<Held["press"]>(
    (key, { said, about, ms, answers, target = OTHER_TARGET, send: work }) => {
      if (deliveries.current.has(key)) {
        return;
      }
      cancelTimer(key);
      note("decided", { ms });
      setProblems((before) => (before.has(key) ? without(before, key) : before));
      const now = Date.now();
      const entry: Press = { said, about, ms, until: now + ms, answers, target };
      const timer = setTimeout(() => void send(key), ms);
      timed.current.set(key, { ...entry, send: work, timer });
      setActions((before) => holdAction(before, key, entry, now));
      // The page went out of sight before the press was held, which `sendAll` has missed.
      if (document.visibilityState === "hidden") {
        void send(key);
      }
    },
    [cancelTimer, send],
  );

  const sendAtOnce = useCallback(
    (key: string, work: () => Promise<void>) => deliver(key, work),
    [deliver],
  );

  useEffect(() => {
    // A page out of sight may never run again, and a press must not be lost with it.
    const sendAll = () => {
      if (document.visibilityState === "hidden") {
        for (const key of timed.current.keys()) {
          void send(key);
        }
      }
    };
    document.addEventListener("visibilitychange", sendAll);
    const waiting = timed.current;
    return () => {
      document.removeEventListener("visibilitychange", sendAll);
      for (const { timer } of waiting.values()) {
        clearTimeout(timer);
      }
      waiting.clear();
    };
  }, [send]);

  const { presses, sent, sending, answers, allSendingAboutList } = useMemo(() => {
    const nextPresses = new Map<string, Press>();
    const nextSent = new Set<string>();
    const nextSending = new Set<string>();
    const nextAnswers: Array<PendingAnswer> = [];
    let sendingListOnly = true;
    for (const action of actions.values()) {
      switch (action.phase) {
        case "holding":
          nextPresses.set(action.key, action.press);
          if (action.press.answers !== undefined) {
            nextAnswers.push(action.press.answers);
          }
          break;
        case "committing":
          nextSending.add(action.key);
          nextSent.add(action.key);
          if (!isListTarget(action.target)) {
            sendingListOnly = false;
          }
          if (action.answers !== undefined) {
            nextAnswers.push(action.answers);
          }
          break;
        case "settled":
          nextSent.add(action.key);
          if (action.answers !== undefined) {
            nextAnswers.push(action.answers);
          }
          break;
        case "undone":
          break;
      }
    }
    return {
      presses: nextPresses,
      sent: nextSent,
      sending: nextSending,
      answers: nextAnswers,
      allSendingAboutList: sendingListOnly,
    };
  }, [actions]);

  const held = useMemo<Held>(
    () => ({
      actions,
      presses,
      sent,
      sending,
      problems,
      answered,
      answers,
      press,
      sendAtOnce,
      undo,
      sendNow: send,
      report,
    }),
    [
      actions,
      presses,
      sent,
      sending,
      problems,
      answered,
      answers,
      press,
      sendAtOnce,
      undo,
      send,
      report,
    ],
  );
  const [newest] = [...presses].slice(-1);
  useOffered(
    newest === undefined
      ? []
      : [{ name: "undo", label: `Undo: ${newest[1].said}`, run: () => void undo(newest[0]) }],
  );
  const shown = [...presses].flatMap(([key, { said, about, ms, until }]) =>
    about === undefined ? [] : [{ key, said, about, ms, until }],
  );
  const failed = [...problems];
  return (
    <HeldContext value={held}>
      {children}
      {(shown.length + failed.length + sending.size > 0 || result !== undefined) && (
        <div className="toasts">
          {sending.size > 0 && (
            <div className="toast" role="status" data-sending="">
              {allSendingAboutList ? "Saving…" : "Sending…"}
            </div>
          )}
          {result !== undefined && (
            <Toast onGone={dismissResult}>
              <span>{result.notice}</span>
            </Toast>
          )}
          {failed.map(([key, problem]) => {
            const { retry } = problem;
            return (
              <Toast key={key} onGone={() => undo(key)}>
                <Notice
                  problem={problem}
                  retry={retry && (() => void deliver(key, retry.work, undefined, retry.target))}
                />
              </Toast>
            );
          })}
          {shown.map(({ key, said, about, ms, until }) => (
            <Toast key={key} ms={ms} until={until} onGone={() => void send(key)}>
              <span className="gist">
                <b>{said}</b> {about}
              </span>
              <button
                type="button"
                onClick={(event) => {
                  spawnToastGhost(event.currentTarget.closest<HTMLElement>(".toast"), 0, 8);
                  undo(key);
                }}
              >
                Undo
              </button>
            </Toast>
          ))}
        </div>
      )}
    </HeldContext>
  );
}

// agent-default (not a user rule): 2026-12-27 — how far a finger pushes a line before it goes.
const PUSH = 40;

/** A line about what was just done, which goes by itself, by its button, or with a push to any side. */
function Toast({
  ms,
  until,
  onGone,
  children,
}: {
  ms?: number;
  until?: number;
  onGone: () => void;
  children: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number }>(undefined);
  const [by, setBy] = useState({ x: 0, y: 0 });
  const [isDragging, setDragging] = useState(false);
  const [still] = useState(() => new Stillness());
  useEffect(() => () => still.over(), [still]);
  const putBack = () => {
    setDragging(false);
    setBy({ x: 0, y: 0 });
  };
  const settle = () => {
    from.current = undefined;
    still.over();
    putBack();
  };
  return (
    <div
      ref={root}
      className="toast"
      role="status"
      data-dragging={isDragging ? "" : undefined}
      style={by.x !== 0 || by.y !== 0 ? { translate: `${by.x}px ${by.y}px` } : undefined}
      onPointerDown={({ clientX: x, clientY: y }) => {
        from.current = { x, y };
        setDragging(true);
      }}
      onPointerMove={({ clientX, clientY, pointerType }) => {
        if (from.current !== undefined) {
          if (pointerType !== "mouse") {
            still.moved(putBack);
          }
          setDragging(true);
          setBy({ x: clientX - from.current.x, y: clientY - from.current.y });
        }
      }}
      onPointerUp={() => {
        const isPushed = Math.hypot(by.x, by.y) > PUSH;
        const dx = by.x;
        const dy = by.y;
        settle();
        if (isPushed) {
          spawnToastGhost(root.current, dx * 1.4, dy * 1.4);
          onGone();
        }
      }}
      onPointerCancel={settle}
      onPointerLeave={settle}
    >
      {children}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => {
          spawnToastGhost(root.current, 0, 8);
          onGone();
        }}
      >
        <CloseIcon />
      </button>
      {ms !== undefined && until !== undefined && <CountdownBar ms={ms} until={until} />}
    </div>
  );
}

export function useHeld(): Held {
  const held = useContext(HeldContext);
  if (held === undefined) {
    throw new Error("useHeld needs HeldPresses around it");
  }
  return held;
}

/** What was pressed, until it is sent: with the seconds left to take it back. */
export function HeldPress({
  press: { said, ms, until },
  about,
  then,
  onUndo,
  children,
}: {
  press: Press;
  about: string;
  /** What the answer sets off once it is sent. */
  then?: string | undefined;
  onUndo: () => void;
  /** What it looks like. */
  children?: ReactNode;
}) {
  const now = useNow();
  return (
    <section className="approval held" aria-label={about} role="status">
      {children}
      <span>
        <b>{said}</b>
        {children === undefined && <span className="quiet"> · {about}</span>}
        {then !== undefined && <span className="then">{then}</span>}
      </span>
      <Button hierarchy="secondary" onClick={onUndo}>
        Undo <span className="left">{Math.max(1, Math.ceil((until - now) / 1000))}</span>
      </Button>
      <CountdownBar ms={ms} until={until} />
    </section>
  );
}
