import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentChanges } from "../src/changes.ts";
import { changedLines } from "./changes.tsx";
import { usePresence, useRetained } from "./held.tsx";
import { useAction } from "./hooks.ts";
import { ChevronIcon, SendIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const SHIP =
  "Ship this. If the repository has a file .agents/ship.md, do what it says. Otherwise open a pull request and watch its checks.";
const REVIEW =
  "Review all your changes as someone who sees them for the first time. Look for mistakes, missing tests and anything that isn't needed. Fix what you find and tell me what you fixed.";

/** A model wrote the replies after reading what may come from anywhere; only these are sent as they are. */
const AT_ONCE: ReadonlySet<string> = new Set(["Yes", "No"]);

// agent-default (not a user rule): 2026-12-26 — how long Ship waits for its second press.
const SURE_MS = 5000;
const EXIT_MS = 200;
const NO_REPLIES: ReadonlyArray<string> = [];

type StepsSnapshot = {
  offered: ReadonlyArray<string>;
  lands: boolean;
  shipping: boolean;
  onward: { id: string; name: string } | undefined;
  hasArchive: boolean;
};

/** What the person is likely to do next, one press away. */
export function NextSteps({
  changes,
  replies,
  about,
  busy,
  shipping,
  next,
  onNext,
  onArchive,
  onEdit,
  send,
}: {
  changes: AgentChanges | undefined;
  replies: ReadonlyArray<string>;
  /** The entry they answer, which tells one question from the next. */
  about: number | undefined;
  busy: boolean;
  /** Its pull request is open already. */
  shipping: boolean;
  /** Another agent with news, offered once this one asks nothing. */
  next: { id: string; name: string } | undefined;
  onNext: (id: string) => void;
  /** Offered once all the agent committed is as far as it can get; it also moves on. */
  onArchive: (() => Promise<void>) | undefined;
  /** Puts a reply in the message box, to change or send. */
  onEdit: (text: string) => void;
  /** The same `key` counts once. */
  send: (text: string, key: string) => Promise<void>;
}) {
  const { pending, problem, run } = useAction();
  const tried = useRef<{ text: string; about: number | undefined; key: string }>(undefined);
  const [answered, setAnswered] = useState<number>();
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) {
      return undefined;
    }
    const timer = setTimeout(() => setSure(false), SURE_MS);
    return () => clearTimeout(timer);
  }, [sure]);

  const said = async (text: string) => {
    if (tried.current?.text !== text || tried.current.about !== about) {
      tried.current = { text, about, key: crypto.randomUUID() };
    }
    const { key } = tried.current;
    setAnswered(about);
    if (await run(() => send(text, key))) {
      tried.current = undefined;
    } else {
      setAnswered(undefined);
    }
  };
  const { inRepository } = changedLines(changes);
  // Once something is sent, nothing that sends takes its place under the same finger.
  const isAnswered = about !== undefined && answered === about;
  const offered = busy || isAnswered ? NO_REPLIES : replies;
  const lands = inRepository && !busy && !isAnswered;
  const onward = offered.length === 0 ? next : undefined;
  const archive = busy || isAnswered ? undefined : onArchive;
  const hasArchive = archive !== undefined;
  const hasContent =
    lands || offered.length > 0 || onward !== undefined || hasArchive || problem !== undefined;
  const { mounted, shown } = usePresence(hasContent, EXIT_MS);
  const currentView = useMemo<StepsSnapshot | undefined>(
    () => (hasContent ? { offered, lands, shipping, onward, hasArchive } : undefined),
    [hasContent, offered, lands, shipping, onward, hasArchive],
  );
  const view = useRetained(currentView, mounted);
  if (!mounted || view === undefined) {
    return null;
  }
  return (
    <div className="next-wrap" data-open={shown ? "" : undefined} inert={!hasContent}>
      <div className="next-inner">
        <div className="next">
          <Notice problem={problem} />
          <div className="steps" role="group" aria-label="Next steps">
            {view.offered.map((reply) => (
              <button
                key={reply}
                type="button"
                className="step"
                disabled={pending || !hasContent}
                onClick={() => (AT_ONCE.has(reply) ? void said(reply) : onEdit(reply))}
              >
                {AT_ONCE.has(reply) && <SendIcon />}
                <span className="gist">{reply}</span>
              </button>
            ))}
            {view.hasArchive && (
              <button
                type="button"
                className="step"
                disabled={pending || !hasContent}
                onClick={() => archive !== undefined && void run(archive)}
              >
                Archive
              </button>
            )}
            {view.lands && view.offered.length > 0 && <span className="rule" aria-hidden="true" />}
            {view.lands && !view.shipping && (
              <button
                type="button"
                className="step"
                data-sure={sure ? "" : undefined}
                disabled={pending || !hasContent}
                onClick={() => {
                  setSure(!sure);
                  if (sure) {
                    void said(SHIP);
                  }
                }}
              >
                {sure && <SendIcon />}
                {sure ? "Press again to ship" : "Ship"}
              </button>
            )}
            {view.lands && (
              <button
                type="button"
                className="step"
                disabled={pending || !hasContent}
                onClick={() => void said(REVIEW)}
              >
                <SendIcon />
                Review
              </button>
            )}
            {view.onward !== undefined && (
              <button
                type="button"
                className="step onward"
                disabled={!hasContent}
                onClick={() => view.onward !== undefined && onNext(view.onward.id)}
              >
                <span className="quiet">Next</span>
                <span className="gist">{view.onward.name}</span>
                <ChevronIcon />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
