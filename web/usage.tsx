import { useState } from "react";
import { placePath } from "./places.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { back } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { UsageBills } from "./usage-bills.tsx";
import { Choices } from "./usage-choices.tsx";
import { UsageModels } from "./usage-models.tsx";

const VIEWS = [
  { value: "bills", label: "Bills" },
  { value: "models", label: "Models" },
];

/** What the owner is charged, and apart from that what the agents used of models, which a subscription covers. */
export function Usage({ agents }: { agents: ReadonlyArray<AgentRow> }) {
  const [view, setView] = useState("bills");
  return (
    <section className="chat" aria-label="Usage">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Usage</h1>
      </header>
      <div className="scroll">
        <div className="rows usage">
          <Choices label="Shown" options={VIEWS} value={view} onChange={setView} />
          {view === "models" ? <UsageModels agents={agents} /> : <UsageBills agents={agents} />}
        </div>
      </div>
    </section>
  );
}
