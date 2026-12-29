import type { Problem } from "./hooks.ts";
import { signInAgain } from "./shell.ts";

export function Notice({ problem, retry }: { problem: Problem | undefined; retry?: () => void }) {
  if (problem === undefined) {
    return null;
  }
  return (
    <div className="notice" role="alert">
      <span>{problem.text}</span>
      {problem.signedOut ? (
        <button type="button" onClick={() => void signInAgain()}>
          Sign in
        </button>
      ) : (
        retry !== undefined && (
          <button type="button" className="link" onClick={retry}>
            Try again
          </button>
        )
      )}
    </div>
  );
}
