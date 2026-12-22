import { useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { api } from "./api.ts";
import { back, go } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { MessageBox } from "./message-box.tsx";

export function NewAgent({
  agents,
  onStarted,
}: {
  agents: ReadonlyArray<AgentRow>;
  onStarted: () => Promise<void>;
}) {
  const [model, setModel] = useState("");
  const models = [...new Set(agents.map((agent) => agent.model))].filter(Boolean).toSorted();
  return (
    <section className="chat" aria-label="New agent">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="Back"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1>New agent</h1>
      </header>
      <div className="scroll start">
        <h2>What should it do?</h2>
        <p className="quiet">
          It gets its own Linux machine and keeps working after you close this page.
        </p>
      </div>
      <MessageBox
        draft="new"
        placeholder="Describe a task"
        focused
        send={async (task, requestId) => {
          const { id } = await api.start({ task, requestId, model });
          await onStarted();
          go(`/a/${id}`, true);
        }}
        footer={
          <label className="model">
            <span className="hidden">Model</span>
            <select value={model} onChange={(event) => setModel(event.currentTarget.value)}>
              <option value="">Default model</option>
              {models.map((id) => (
                <option key={id} value={id}>
                  {modelName(id)}
                </option>
              ))}
            </select>
          </label>
        }
      />
    </section>
  );
}
