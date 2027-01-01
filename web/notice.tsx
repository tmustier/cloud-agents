import { useState } from "react";
import { askAbout } from "./ask-in-new.ts";
import { go } from "./hooks.ts";
import { AlertIcon, WeakSignalIcon } from "./icons.tsx";
import type { Problem } from "./problem.ts";
import { signInAgain } from "./shell.ts";

/** A retry clears `problem` or replaces it with the new failure, even when its words are the same. */
export function Notice({
  problem,
  retry,
  onOpen,
}: {
  problem: Problem | undefined;
  retry?: () => void;
  /** Runs as the place that the problem names is opened. */
  onOpen?: () => void;
}) {
  if (problem === undefined) {
    return null;
  }
  const isConnection = problem.isConnection === true;
  const { opens } = problem;
  return (
    <div className="notice" role="alert" data-connection={isConnection ? "" : undefined}>
      {isConnection ? <WeakSignalIcon /> : <AlertIcon />}
      <p>
        <span>{problem.text}</span>{" "}
        {problem.showing !== undefined && <span className="quiet">{problem.showing}</span>}
      </p>
      <span className="notice-does">
        {opens === undefined && !isConnection && !problem.signedOut && problem.isHint !== true && (
          <AskWhy key={problem.text} problem={problem} />
        )}
        {opens !== undefined && !problem.signedOut && (
          <button
            type="button"
            onClick={() => {
              onOpen?.();
              go(opens);
            }}
          >
            Open
          </button>
        )}
        {problem.signedOut ? (
          <button type="button" onClick={() => void signInAgain()}>
            Sign in
          </button>
        ) : (
          retry !== undefined && <Retry problem={problem} retry={retry} />
        )}
      </span>
    </div>
  );
}

/** Starts a thread about the error. New agent is where one would be written, so there it has no place of its own. */
function AskWhy({ problem }: { problem: Problem }) {
  const [seen] = useState(() => new Date());
  return location.pathname === "/new" ? null : (
    <button
      type="button"
      title="Ask an agent about this error"
      onClick={() => void askAbout(problem, seen)}
    >
      Ask why
    </button>
  );
}

function Retry({ problem, retry }: { problem: Problem; retry: () => void }) {
  const [tried, setTried] = useState<Problem>();
  const pending = tried === problem;
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        setTried(problem);
        retry();
      }}
    >
      {pending ? "Trying…" : "Try again"}
    </button>
  );
}
