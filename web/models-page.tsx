import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { Loading } from "./cloud.tsx";
import { back, useRead } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { readSignIns, storedSignIns } from "./kept.ts";
import { placePath } from "./places.ts";
import { ModelSignIns } from "./settings-models.tsx";
import { ModelUse, useModelUse } from "./usage-models.tsx";

/** The model providers, with what is left of each subscription, and what the agents used of their models. */
export function ModelsPage({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  const signIns = useRead(readSignIns, storedSignIns);
  const use = useModelUse();
  return (
    <section className="chat" aria-label="Models">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Models</h1>
        {use.isUpdating && (
          <div className="updating" role="status">
            <Loading says="Updating…" />
          </div>
        )}
      </header>
      <div className="scroll">
        <div className="rows usage models-page">
          <div className="settings-part">
            <ModelSignIns signIns={signIns} />
          </div>
          <ModelUse agents={agents} read={use} />
        </div>
      </div>
    </section>
  );
}
