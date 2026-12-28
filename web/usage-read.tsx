import { Loading } from "./cloud.tsx";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";

/** What stands above a report until it is read, or when it can't be. */
export function ReadAgain({
  of: { value, problem, refresh },
}: {
  of: { value: unknown; problem: Problem | undefined; refresh: () => Promise<void> };
}) {
  return (
    <>
      <Notice problem={problem} />
      {problem !== undefined && (
        <button type="button" className="plain" onClick={() => void refresh()}>
          Try again
        </button>
      )}
      {value === undefined && problem === undefined && <Loading />}
    </>
  );
}
