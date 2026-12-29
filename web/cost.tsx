import { placePath } from "./places.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { back } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { UsageBills } from "./usage-bills.tsx";

/** What the owner is charged. */
export function Cost({ agents }: { agents: ReadonlyArray<AgentRow> }) {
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
      </header>
      <div className="scroll">
        <div className="rows usage">
          <UsageBills agents={agents} />
        </div>
      </div>
    </section>
  );
}
