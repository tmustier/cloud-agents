import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import { DoneIcon, SandboxIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { Picker, useClosePicker } from "./picker.tsx";
import type { sandboxChoice } from "./sandbox-choice.ts";
import { Group, Unread } from "./settings-part.tsx";
import type { Read } from "./settings-part.tsx";

const name = (provider: SandboxProvider | undefined) =>
  provider === "e2b" ? "E2B · offline" : provider === "cloudflare" ? "Cloudflare" : "Default";
const limits =
  "E2B supports files, shell, Pi, terminal, pause and R2 backups. No internet, credentials, knowledge base, skills, desktop or previews. Repositories, Chrome profiles, network allowlists, routing and Antigravity need Cloudflare.";

type Selection = ReturnType<typeof sandboxChoice>;
function Options({
  value,
  onPick,
  selection,
  hasKey,
}: {
  value: SandboxProvider | undefined;
  onPick: (provider: SandboxProvider | undefined) => void;
  selection?: Selection;
  hasKey: boolean;
}) {
  const close = useClosePicker();
  const option = (
    provider: SandboxProvider | undefined,
    label: string,
    note?: string,
    disabled = false,
  ) => (
    <button
      type="button"
      className="item-head"
      aria-pressed={value === provider}
      disabled={disabled}
      onClick={() => {
        close();
        onPick(provider);
      }}
    >
      <span className="what">
        {label}
        {note !== undefined && <span className="quiet">{note}</span>}
      </span>
      {value === provider && <DoneIcon />}
    </button>
  );
  return (
    <>
      {selection !== undefined &&
        option(
          undefined,
          "Use my default",
          selection.automatic === undefined ? undefined : name(selection.automatic),
        )}
      {option("cloudflare", "Cloudflare", "Full sandbox with network access")}
      {option(
        "e2b",
        "E2B · offline",
        selection === undefined
          ? hasKey
            ? undefined
            : "Add an E2B API key in Platform keys."
          : selection.unavailable,
        !hasKey || selection?.unavailable !== undefined,
      )}
    </>
  );
}

export function SandboxSettings({
  settings,
  showKeys,
}: {
  settings: Read<SandboxProviderSettings>;
  showKeys: () => void;
}) {
  const action = useAction();
  return (
    <>
      <Unread of={settings} />
      <Notice problem={action.problem} />
      {settings.value !== undefined && (
        <Group
          title="Default for new agents"
          note={
            <>
              Each agent keeps its sandbox. If E2B can’t run a setup or its key is missing, the
              default falls back to Cloudflare.{" "}
              <button type="button" className="link" onClick={showKeys}>
                Manage platform keys
              </button>
            </>
          }
        >
          <div inert={action.pending}>
            <Options
              value={settings.value.provider}
              hasKey={settings.value.hasKey}
              onPick={(provider) => {
                if (provider !== undefined) {
                  void action.run(async () => {
                    await api.setSandboxProvider(provider);
                    await settings.refresh();
                  });
                }
              }}
            />
          </div>
        </Group>
      )}
      <p className="quiet">{limits}</p>
    </>
  );
}

export function SandboxPicker({
  value,
  selection,
  settings,
  onChange,
}: {
  value: SandboxProvider | undefined;
  selection: Selection;
  settings: Read<SandboxProviderSettings>;
  onChange: (provider: SandboxProvider | undefined) => void;
}) {
  return (
    <Picker
      label="Sandbox"
      title="Sandbox for this agent"
      className="setup-line sandbox-line"
      opener={
        <>
          <SandboxIcon />
          <span className="gist">{name(value ?? selection.automatic)}</span>
          <span className="from">Sandbox</span>
          <UnfoldMoreIcon />
        </>
      }
    >
      <div className="sandbox-options">
        <Notice problem={settings.problem} retry={() => void settings.refresh()} />
        <Options
          value={value}
          selection={selection}
          hasKey={settings.value?.hasKey === true}
          onPick={onChange}
        />
        <p className="quiet">{limits}</p>
        <p className="quiet">You can’t change this agent’s sandbox after it starts.</p>
      </div>
    </Picker>
  );
}
