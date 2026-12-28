import { api } from "./api.ts";
import { back, useRead } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { YourDetails } from "./settings-details.tsx";
import { Connections } from "./settings-connections.tsx";
import { Keys } from "./settings-keys.tsx";
import { ModelSignIns } from "./settings-models.tsx";
import { Projects } from "./settings-projects.tsx";
import { Secrets } from "./settings-secrets.tsx";
import { VoiceSettings } from "./settings-voice.tsx";
import { WorkspacePart } from "./settings-workspace.tsx";

/** Your sign-ins, keys, connections and secrets. Their values go in here and are never shown again. */
export function Settings() {
  const { value: person } = useRead(api.whoami);
  const { value: details, problem, refresh } = useRead(api.details);
  return (
    <section className="chat" aria-label="Settings">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Settings</h1>
      </header>
      <div className="scroll">
        <div className="rows settings">
          <ModelSignIns />
          <Keys />
          <Connections />
          <YourDetails details={details} problem={problem} refresh={refresh} />
          <Secrets addresses={details?.addresses} />
          <VoiceSettings />
          <Projects />
          <WorkspacePart />
          {person !== undefined && (
            <p className="quiet">
              You are {person.displayName}
              {person.displayName === person.owner ? "" : ` (${person.owner})`}.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
