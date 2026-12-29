import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { api } from "./api.ts";
import { back, useRead } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { placePath } from "./places.ts";
import { ModelSignIns } from "./settings-models.tsx";
import { ModelUse } from "./usage-models.tsx";

/** The model providers, with what is left of each subscription, and what the agents used of their models. */
export function ModelsPage({ agents }: { agents: ReadonlyArray<AgentRow> }) {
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
      </header>
      <div className="scroll">
        <div className="rows usage models-page">
          <div className="settings-part">
            <ModelSignIns signIns={useRead(api.signIns)} />
          </div>
          <ModelUse agents={agents} />
        </div>
      </div>
    </section>
  );
}
