import type { Problem } from "./hooks.ts";
import { AlertIcon, WeakSignalIcon } from "./icons.tsx";
import { signInAgain } from "./shell.ts";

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
        retry !== undefined && (
          <button type="button" onClick={retry}>
            Try again
          </button>
        )
      )}
    </div>
  );
}
