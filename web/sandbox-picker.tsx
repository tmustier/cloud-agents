import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import { DoneIcon, SandboxIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { Picker, useClosePicker } from "./picker.tsx";
import type { sandboxChoice } from "./sandbox-choice.ts";
import { Group } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

const name = (provider: SandboxProvider | undefined) =>
  provider === "e2b" ? "E2B" : provider === "cloudflare" ? "Cloudflare" : "Default";
function SandboxDetails() {
  return (
    <>
      <p className="quiet">
        E2B uses a local proxy for HTTP and HTTPS, with no direct network access. It supports GitHub
        repositories, domain lists, request and environment secrets, your knowledge base, files,
        shell, Pi, terminal, pause and R2 backups.
      </p>
      <p className="quiet">
        Choose Cloudflare for desktop, Chrome profiles, previews, built-in skills, routing through
        paired runners or Antigravity.
      </p>
    </>
  );
}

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
        "E2B",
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
  settings: Answered<SandboxProviderSettings>;
  showKeys: () => void;
}) {
  const action = useAction();
  return (
    <>
      <Notice problem={settings.problem} />
      <Notice problem={action.problem} />
      {settings.value !== undefined && (
        <Group
          title="Default for new agents"
          note={
            <>
              Existing offline E2B agents stay offline. New agents use Cloudflare if the E2B key is
              missing or the setup requires it.{" "}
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
      <SandboxDetails />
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
  settings: Answered<SandboxProviderSettings>;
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
        <SandboxDetails />
        <p className="quiet">You can’t change this agent’s sandbox after it starts.</p>
      </div>
    </Picker>
  );
}
