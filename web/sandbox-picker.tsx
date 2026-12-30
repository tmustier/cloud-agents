import { Button, Input } from "@earendil-works/elanor-react";
import { FolderIcon } from "@earendil-works/elanor-icons-react/folder";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { useState } from "react";
import type { RunnerRecord } from "../src/runner-protocol.ts";
import { isSandboxProvider } from "../src/sandbox-provider.ts";
import type { SandboxProvider, SandboxProviderSettings } from "../src/sandbox-provider.ts";
import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import { DesktopIcon, DoneIcon, SandboxIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { Picker, useClosePicker } from "./picker.tsx";
import { isRunnerChoice, runnerIdOf } from "./sandbox-choice.ts";
import type { MachineChoice, sandboxChoice } from "./sandbox-choice.ts";
import { fieldTime } from "./later.ts";
import { useMinute } from "./minute.ts";
import { Group, Item } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

const names = { cloudflare: "Cloudflare", e2b: "E2B", sailbox: "Sailbox" };
const name = (provider: SandboxProvider | "random" | undefined) =>
  provider === undefined ? "Default" : provider === "random" ? "Random (trial)" : names[provider];

const trialNote =
  "Instead of your default, each new agent gets Cloudflare, E2B or Sailbox at random. Your pick overrides the draw. Cloudflare-only setups use Cloudflare. For desktop, skills, previews or runner routing, trial agents move to Cloudflare with only their workspace files.";

function runnerMeta(runner: RunnerRecord): string {
  const parts = [
    runner.hostname !== undefined && runner.hostname !== runner.name ? runner.hostname : undefined,
    runner.defaultCwd,
  ].filter((part): part is string => part !== undefined && part !== "");
  return parts.join(" · ");
}

function SandboxDetails({ hasRunners = false }: { hasRunners?: boolean }) {
  return (
    <>
      <p className="quiet">
        E2B and Sailbox proxy HTTP and HTTPS without direct internet access. Both support GitHub,
        domain lists, request and environment secrets, your knowledge base, files, shell, Pi,
        terminal, memory pause and R2 backups.
      </p>
      <p className="quiet">
        Choose Cloudflare for desktop, Chrome profiles, previews, built-in skills, routing through
        paired runners or Antigravity.
      </p>
      {hasRunners && (
        <p className="quiet">
          Runners work directly on your paired machine with its local files, without a GitHub clone
          or Chrome profile.
        </p>
      )}
    </>
  );
}

type Selection = ReturnType<typeof sandboxChoice>;
function Options({
  value,
  onPick,
  selection,
  settings,
  runners,
}: {
  value: MachineChoice | undefined;
  onPick: (choice: MachineChoice | undefined) => void;
  selection?: Selection;
  settings: SandboxProviderSettings | undefined;
  runners?: ReadonlyArray<RunnerRecord> | undefined;
}) {
  const close = useClosePicker();
  const option = (
    provider: SandboxProvider | undefined,
    label: string,
    note?: string,
    disabled = false,
  ) => (
    <button
      key={provider}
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
          selection.automatic === "random" ? "Random (trial)" : "Use my default",
          selection.automatic === "random"
            ? "Cloudflare, E2B or Sailbox. Choose below to skip the draw."
            : selection.automatic === undefined
              ? undefined
              : name(selection.automatic),
        )}
      {option("cloudflare", "Cloudflare", "Full sandbox with network access")}
      {(["e2b", "sailbox"] as const).map((provider) => {
        const hasKey = provider === "e2b" ? settings?.hasKey : settings?.hasSailboxKey;
        const note =
          selection !== undefined
            ? selection.unavailable[provider]
            : hasKey
              ? undefined
              : `Add ${provider === "e2b" ? "an E2B" : "a Sailbox"} API key in Platform keys.`;
        return option(provider, names[provider], note, !hasKey || note !== undefined);
      })}
      {runners !== undefined && runners.length > 0 && (
        <div className="sandbox-group">
          <h3 className="sandbox-heading">Runners</h3>
          {runners.map((runner) => {
            const target: `runner:${string}` = `runner:${runner.id}`;
            const meta = runnerMeta(runner);
            return (
              <button
                key={runner.id}
                type="button"
                className="item-head"
                aria-pressed={value === target}
                onClick={() => {
                  close();
                  onPick(target);
                }}
              >
                <DesktopIcon />
                <span className="what">
                  {runner.name || runner.id}
                  <span className="quiet">
                    <span className="runner-state" data-online={runner.online ? "" : undefined}>
                      {runner.online ? "Online" : "Offline"}
                    </span>
                    {meta !== "" && ` · ${meta}`}
                  </span>
                </span>
                {value === target && <DoneIcon />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

function Trial({
  settings,
  save,
  pending,
}: {
  settings: SandboxProviderSettings;
  save: (until: number | null) => void;
  pending: boolean;
}) {
  const now = useMinute();
  const until = settings.trialUntil;
  const active = until !== undefined && until > now;
  const ready = settings.hasKey && settings.hasSailboxKey === true;
  const [end, setEnd] = useState("");
  const at = Date.parse(end);
  return (
    <Group title="Sandbox trial" note={trialNote}>
      <Item
        name="Random assignment"
        value={active ? (ready ? "On" : "Paused") : "Off"}
        detail={
          !ready
            ? "Add both E2B and Sailbox keys in Platform keys."
            : active
              ? `Ends ${new Date(until).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
              : undefined
        }
      >
        {ready || active
          ? () =>
              active ? (
                <Button disabled={pending} onClick={() => save(null)}>
                  End trial now
                </Button>
              ) : (
                <>
                  <label>
                    Ends at (local time)
                    <br />
                    <input
                      type="datetime-local"
                      min={fieldTime(now)}
                      value={end}
                      onChange={(event) => setEnd(event.target.value)}
                    />
                  </label>
                  <Button disabled={pending || !(at > now)} onClick={() => save(at)}>
                    Start trial
                  </Button>
                </>
              )
          : undefined}
      </Item>
    </Group>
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
              Existing offline E2B agents stay offline. New agents use Cloudflare if the selected
              provider’s key is missing or the setup requires it.{" "}
              <button type="button" className="link" onClick={showKeys}>
                Manage platform keys
              </button>
            </>
          }
        >
          <div inert={action.pending}>
            <Options
              value={settings.value.provider}
              settings={settings.value}
              onPick={(provider) => {
                if (isSandboxProvider(provider)) {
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
      {settings.value !== undefined && (
        <Trial
          settings={settings.value}
          pending={action.pending}
          save={(until) => {
            void action.run(async () => {
              await api.setSandboxTrial(until);
              await settings.refresh();
            });
          }}
        />
      )}
      <SandboxDetails />
    </>
  );
}

export function SandboxPicker({
  value,
  runners,
  selection,
  settings,
  onChange,
}: {
  value: MachineChoice | undefined;
  runners: ReadonlyArray<RunnerRecord> | undefined;
  selection: Selection;
  settings: Answered<SandboxProviderSettings>;
  onChange: (choice: MachineChoice | undefined) => void;
}) {
  const hasRunners = (runners?.length ?? 0) > 0;
  const pickedRunner = isRunnerChoice(value)
    ? runners?.find((runner) => runner.id === runnerIdOf(value))
    : undefined;
  return (
    <Picker
      label={hasRunners ? "Sandbox or runner" : "Sandbox"}
      title={hasRunners ? "Where this agent runs" : "Sandbox for this agent"}
      className="setup-line sandbox-line"
      opener={
        isRunnerChoice(value) ? (
          <>
            <DesktopIcon />
            <span className="gist">{pickedRunner?.name || runnerIdOf(value)}</span>
            <span className="from">
              {pickedRunner?.online === false ? "Runner · offline" : "Runner"}
            </span>
            <UnfoldMoreIcon />
          </>
        ) : (
          <>
            <SandboxIcon />
            <span className="gist">{name(value ?? selection.automatic)}</span>
            <span className="from">Sandbox</span>
            <UnfoldMoreIcon />
          </>
        )
      }
    >
      <div className="sandbox-options">
        <Notice problem={settings.problem} retry={() => void settings.refresh()} />
        <Options
          value={value}
          runners={runners}
          selection={selection}
          settings={settings.value}
          onPick={onChange}
        />
        <SandboxDetails hasRunners={hasRunners} />
        {selection.automatic === "random" ? (
          <p className="quiet">
            For desktop, skills, previews or runner routing, trial agents move to Cloudflare with
            only their workspace files.
          </p>
        ) : (
          <p className="quiet">
            {hasRunners
              ? "You can’t change where this agent runs after it starts."
              : "You can’t change this agent’s sandbox after it starts."}
          </p>
        )}
      </div>
    </Picker>
  );
}

function FolderForm({
  runner,
  value,
  onChange,
}: {
  runner: RunnerRecord | undefined;
  value: string;
  onChange: (cwd: string) => void;
}) {
  const close = useClosePicker();
  const [draft, setDraft] = useState(value);
  return (
    <form
      className="folder-form"
      onSubmit={(event) => {
        event.preventDefault();
        onChange(draft.trim());
        close();
      }}
    >
      <Input
        aria-label="Working folder"
        placeholder={runner?.defaultCwd ?? "/path/to/folder"}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      <p className="quiet">
        {runner?.defaultCwd !== undefined && runner.defaultCwd !== ""
          ? `Leave blank to use ${runner.defaultCwd}.`
          : "Path on the runner machine. Leave blank to use its default folder."}
      </p>
      <div className="share-acts">
        <Button type="submit">Use folder</Button>
        {value.trim() !== "" && (
          <button
            type="button"
            className="plain"
            onClick={() => {
              onChange("");
              close();
            }}
          >
            Use default
          </button>
        )}
      </div>
    </form>
  );
}

/** Picks an optional working folder on a paired runner. */
export function RunnerFolderPicker({
  runner,
  value,
  className,
  onChange,
}: {
  runner: RunnerRecord | undefined;
  value: string;
  className: string;
  onChange: (cwd: string) => void;
}) {
  const shown = value.trim();
  return (
    <Picker
      label="Working folder"
      title="Working folder"
      className={className}
      opener={
        <>
          <FolderIcon />
          <span className={shown === "" ? "gist quiet" : "gist"}>
            {shown || runner?.defaultCwd || "Default folder"}
          </span>
          <span className="from">Folder</span>
          <UnfoldMoreIcon />
        </>
      }
    >
      <FolderForm runner={runner} value={value} onChange={onChange} />
    </Picker>
  );
}
