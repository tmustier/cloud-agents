import { placePath } from "./places.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { back } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { Loading } from "./cloud.tsx";
import { isSettled } from "./question.ts";
import type { Known } from "./question.ts";
import { UsageBills } from "./usage-bills.tsx";
import { useBills } from "./use-bills.ts";

/** What the owner is charged. */
export function Cost({
  list,
}: {
  list: Pick<Known<ReadonlyArray<AgentRow>>, "value" | "problem">;
}) {
  const read = useBills();
  return (
    <section className="chat" aria-label="Cost">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Cost</h1>
        {read.isUpdating && (
          <div className="updating" role="status">
            <Loading says="Updating…" />
          </div>
        )}
      </header>
      <div className="scroll">
        <div className="rows usage">
          <UsageBills agents={list.value ?? []} read={read} isWaiting={!isSettled(list)} />
        </div>
      </div>
    </section>
  );
}
