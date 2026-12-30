import { useState } from "react";
import { AlertIcon, WeakSignalIcon } from "./icons.tsx";
import type { Problem } from "./problem.ts";
import { signInAgain } from "./shell.ts";

/** A retry clears `problem` or replaces it with the new failure, even when its words are the same. */
export function Notice({ problem, retry }: { problem: Problem | undefined; retry?: () => void }) {
  if (problem === undefined) {
    return null;
  }
  const isConnection = problem.isConnection === true;
  return (
    <div className="notice" role="alert" data-connection={isConnection ? "" : undefined}>
      {isConnection ? <WeakSignalIcon /> : <AlertIcon />}
      <p>
        <span>{problem.text}</span>{" "}
        {problem.showing !== undefined && <span className="quiet">{problem.showing}</span>}
      </p>
      {problem.signedOut ? (
        <button type="button" onClick={() => void signInAgain()}>
          Sign in
        </button>
      ) : (
        retry !== undefined && <Retry problem={problem} retry={retry} />
      )}
    </div>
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
