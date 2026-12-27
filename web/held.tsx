import { Button } from "@earendil-works/elanor-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { problemOf, useNow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { useOffered } from "./offered.ts";

/** A press that has not been sent yet. */
type Press = { said: string; about?: string | undefined; until: number };
type ToPress = { said: string; about?: string; ms: number; send: () => Promise<void> };
type Timed = Press & { send: () => Promise<void>; timer: ReturnType<typeof setTimeout> };

type Held = {
  presses: ReadonlyMap<string, Press>;
  /** Sent, and maybe not in the list yet. */
  sent: ReadonlySet<string>;
  problems: ReadonlyMap<string, Problem>;
  /** Sends once `ms` are over in which it can be taken back. With `about`, the page itself shows it meanwhile. */
  press: (key: string, of: ToPress) => void;
  undo: (key: string) => void;
};

/** What the keys of presses that archive begin with, before the ids of the agents. */
export const ARCHIVE = "archive ";

const HeldContext = createContext<Held | undefined>(undefined);

function without<T>(map: ReadonlyMap<string, T>, key: string): ReadonlyMap<string, T> {
  return new Map([...map].filter(([other]) => other !== key));
}

/** Holds presses for the whole page, so that one outlasts the view it was made in. */
export function HeldPresses({ children }: { children: React.ReactNode }) {
  const [presses, setPresses] = useState<ReadonlyMap<string, Press>>(new Map());
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [problems, setProblems] = useState<ReadonlyMap<string, Problem>>(new Map());
  const timed = useRef(new Map<string, Timed>());
  const undo = useCallback((key: string) => {
    clearTimeout(timed.current.get(key)?.timer);
    timed.current.delete(key);
    setPresses(new Map(timed.current));
    setProblems((before) => without(before, key));
  }, []);
  const send = useCallback(
    async (key: string) => {
      const one = timed.current.get(key);
      if (one === undefined) {
        return;
      }
      setSent((before) => new Set([...before, key]));
      undo(key);
      const forget = () =>
        setSent((before) => new Set([...before].filter((other) => other !== key)));
      try {
        await one.send();
        if (key.startsWith(ARCHIVE)) {
          // The list has been read again by now, and the agent may come back later.
          forget();
        }
      } catch (error) {
        setProblems((before) => new Map([...before, [key, problemOf(error)]]));
        forget();
      }
    },
    [undo],
  );
  const press = useCallback<Held["press"]>(
    (key, { said, about, ms, send: work }) => {
      undo(key);
      const timer = setTimeout(() => void send(key), ms);
      timed.current.set(key, { said, about, until: Date.now() + ms, send: work, timer });
      setPresses(new Map(timed.current));
    },
    [undo, send],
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
    return () => document.removeEventListener("visibilitychange", sendAll);
  }, [send]);
  const held = useMemo(
    () => ({ presses, sent, problems, press, undo }),
    [presses, sent, problems, press, undo],
  );
  const [newest] = [...presses].slice(-1);
  useOffered(
    newest === undefined
      ? []
      : [{ name: "undo", label: `Undo: ${newest[1].said}`, run: () => undo(newest[0]) }],
  );
  const shown = [...presses].flatMap(([key, { said, about, until }]) =>
    about === undefined ? [] : [{ key, said, about, until }],
  );
  const failed = [...problems].filter(([key]) => key.startsWith(ARCHIVE));
  return (
    <HeldContext value={held}>
      {children}
      {shown.length + failed.length > 0 && (
        <div className="toasts">
          {failed.map(([key, problem]) => (
            <div key={key} className="toast">
              <Notice problem={problem} />
              <Button hierarchy="secondary" onClick={() => undo(key)}>
                Close
              </Button>
            </div>
          ))}
          {shown.map(({ key, said, about, until }) => (
            <HeldPress key={key} press={{ said, until }} about={about} onUndo={() => undo(key)} />
          ))}
        </div>
      )}
    </HeldContext>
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
  press: { said, until },
  about,
  onUndo,
}: {
  press: Press;
  about: string;
  onUndo: () => void;
}) {
  const now = useNow();
  return (
    <section className="approval held" aria-label={about} role="status">
      <span>
        <b>{said}</b> · <span className="quiet">{about}</span>
      </span>
      <Button hierarchy="secondary" onClick={onUndo}>
        Undo <span className="left">{Math.max(1, Math.ceil((until - now) / 1000))}</span>
      </Button>
    </section>
  );
}
