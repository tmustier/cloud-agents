import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePresence } from "./held.tsx";
import { useRetained } from "./retained.ts";
import { useAction } from "./hooks.ts";
import { SendIcon } from "./icons.tsx";
import type { LiveAnswers } from "./live-answers.ts";
import { Notice } from "./notice.tsx";
import { hasSuggestion } from "./suggestions.ts";

const AT_ONCE: ReadonlySet<string> = new Set(["Yes", "No"]);

const EXIT_MS = 200;
const NO_REPLIES: ReadonlyArray<string> = [];

type StepsSnapshot = {
  offered: ReadonlyArray<string>;
  hasArchive: boolean;
};

export function NextSteps({
  replies,
  about,
  ready,
  catchingUp,
  busy,
  box,
  onArchive,
  onToggle,
  send,
}: {
  replies: ReadonlyArray<string>;
  about: number | undefined;
  ready: boolean;
  catchingUp: boolean;
  busy: boolean;
  box: Pick<LiveAnswers, "watchWritten" | "written">;
  onArchive: (() => Promise<void>) | undefined;
  onToggle: (text: string) => void;
  send: (text: string, key: string) => Promise<void>;
}) {
  const { pending, problem, run } = useAction();
  // A string, so that writing in the box draws this again only when a suggestion comes or goes.
  const taken = useSyncExternalStore(box.watchWritten, () =>
    replies.map((reply) => (hasSuggestion(box.written(), reply) ? "1" : "0")).join(""),
  );
  const isTaken = (reply: string) => taken[replies.indexOf(reply)] === "1";
  const tried = useRef<{ text: string; about: number | undefined; key: string }>(undefined);
  const [answered, setAnswered] = useState<number>();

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
  const isAnswered = about !== undefined && answered === about;
  const offered = busy || isAnswered ? NO_REPLIES : replies;
  const archive = busy || isAnswered ? undefined : onArchive;
  const hasArchive = archive !== undefined;
  const hasContent = offered.length > 0 || hasArchive || problem !== undefined;
  const keepOpen = useRetained(hasContent || undefined, catchingUp && !busy);
  const { mounted, shown } = usePresence(keepOpen === true, EXIT_MS);
  const currentView = useMemo<StepsSnapshot | undefined>(
    () => (hasContent ? { offered, hasArchive } : undefined),
    [hasContent, offered, hasArchive],
  );
  const view = useRetained(currentView, mounted);
  if (!mounted || view === undefined) {
    return null;
  }
  return (
    <div
      className="next-wrap"
      data-open={shown ? "" : undefined}
      data-taken={taken.includes("1") ? "" : undefined}
      inert={!hasContent || catchingUp}
    >
      <div className="next-inner">
        <div className="next">
          <Notice problem={problem} />
          <div key={about} className="steps" role="group" aria-label="Next steps">
            {view.offered.map((reply) => (
              <button
                key={reply}
                type="button"
                className="step"
                aria-pressed={AT_ONCE.has(reply) ? undefined : isTaken(reply)}
                disabled={pending || !hasContent || !ready}
                onClick={() => (AT_ONCE.has(reply) ? void said(reply) : onToggle(reply))}
              >
                {AT_ONCE.has(reply) && <SendIcon />}
                <span className="gist">{reply}</span>
              </button>
            ))}
            {view.hasArchive && !taken.includes("1") && (
              <button
                type="button"
                className="step"
                disabled={pending || !hasContent || !ready}
                onClick={() => archive !== undefined && void run(archive)}
              >
                Archive
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
