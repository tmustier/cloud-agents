import { Button } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { AgentChanges } from "../src/changes.ts";
import { changedCount, changedLines } from "./changes.tsx";
import { useAction } from "./hooks.ts";
import { SendIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const SHIP =
  "Ship this. If the repository has a file .agents/ship.md, do what it says. Otherwise open a pull request and watch its checks.";
const REVIEW =
  "Review all your changes as someone who sees them for the first time. Look for mistakes, missing tests and anything that isn't needed. Fix what you find and tell me what you fixed.";

/** A model wrote the replies after reading what may come from anywhere; only these are sent as they are. */
const AT_ONCE: ReadonlySet<string> = new Set(["Yes", "No"]);

// agent-default (not a user rule): 2026-12-26 — how long Ship waits for its second press.
const SURE_MS = 5000;

/** What the person is likely to do next, one press away. */
export function NextSteps({
  changes,
  replies,
  about,
  busy,
  shipping,
  onChanges,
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
  onChanges: () => void;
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
    if (await run(() => send(text, key))) {
      tried.current = undefined;
      setAnswered(about);
    }
  };
  const count = changedCount(changes);
  const { additions, deletions, inRepository } = changedLines(changes);
  const offered = busy || (about !== undefined && answered === about) ? [] : replies;
  const lands = inRepository && !busy;
  if (count === 0 && offered.length === 0 && problem === undefined) {
    return null;
  }
  return (
    <div className="next">
      <Notice problem={problem} />
      {offered.map((reply) => (
        <Button
          key={reply}
          hierarchy="secondary"
          iconStart={AT_ONCE.has(reply) ? <SendIcon /> : undefined}
          disabled={pending}
          onClick={() => (AT_ONCE.has(reply) ? void said(reply) : onEdit(reply))}
        >
          {reply}
        </Button>
      ))}
      {count > 0 && (
        <Button
          hierarchy="secondary"
          aria-label={`Changes: ${count === 1 ? "1 file" : `${count} files`}`}
          onClick={onChanges}
        >
          {additions + deletions === 0 ? (
            `${count === 1 ? "1 file" : `${count} files`}`
          ) : (
            <span className="lines">
              <span className="added">+{additions}</span>{" "}
              <span className="removed">−{deletions}</span>
            </span>
          )}
        </Button>
      )}
      {lands && !shipping && (
        <Button
          hierarchy="secondary"
          disabled={pending}
          onClick={() => {
            setSure(!sure);
            if (sure) {
              void said(SHIP);
            }
          }}
        >
          {sure ? "Press again to ship" : "Ship"}
        </Button>
      )}
      {lands && (
        <Button hierarchy="secondary" disabled={pending} onClick={() => void said(REVIEW)}>
          Review
        </Button>
      )}
    </div>
  );
}
