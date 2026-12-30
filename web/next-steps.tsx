import { useMemo, useRef, useState } from "react";
import { usePresence } from "./held.tsx";
import { useRetained } from "./retained.ts";
import { useAction } from "./hooks.ts";
import { SendIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

/** A model wrote the replies after reading what may come from anywhere; only these are sent as they are. */
const AT_ONCE: ReadonlySet<string> = new Set(["Yes", "No"]);

const EXIT_MS = 200;
const NO_REPLIES: ReadonlyArray<string> = [];

type StepsSnapshot = {
  offered: ReadonlyArray<string>;
  hasArchive: boolean;
};

/** What the person is likely to do next, one press away. */
export function NextSteps({
  replies,
  about,
  reserved,
  ready,
  catchingUp,
  busy,
  onArchive,
  onEdit,
  send,
}: {
  replies: ReadonlyArray<string>;
  /** The entry they answer, which tells one question from the next. */
  about: number | undefined;
  /** Space while the first view is placed, before the end may count as seen. */
  reserved: boolean;
  /** The live feed confirms that this is still the visible end. */
  ready: boolean;
  catchingUp: boolean;
  busy: boolean;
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
  // Once something is sent, nothing that sends takes its place under the same finger.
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
      data-reserved={reserved ? "" : undefined}
      inert={!hasContent || reserved || catchingUp}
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
                disabled={pending || !hasContent || !ready}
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
