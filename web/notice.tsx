import type { Problem } from "./hooks.ts";

export function Notice({ problem }: { problem: Problem | undefined }) {
  if (problem === undefined) {
    return null;
  }
  return (
    <div className="notice" role="alert">
      <span>{problem.text}</span>
      {problem.signedOut && (
        <button type="button" onClick={() => location.reload()}>
          Sign in
        </button>
      )}
    </div>
  );
}
