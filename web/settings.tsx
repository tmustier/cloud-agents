import { useEffect } from "react";
import type { ReactNode } from "react";
import { api } from "./api.ts";
import { back, go, useNarrow, useRead } from "./hooks.ts";
import {
  BackIcon,
  ChevronIcon,
  ConnectionsIcon,
  DetailsIcon,
  KeyIcon,
  MembersIcon,
  ModelsIcon,
  PlatformIcon,
  ProjectsIcon,
  VoiceIcon,
} from "./icons.tsx";
import { Connections } from "./settings-connections.tsx";
import { YourDetails } from "./settings-details.tsx";
import { GITHUB, PlatformKeys, platformKeys } from "./settings-keys.tsx";
import { ModelSignIns } from "./settings-models.tsx";
import { Projects } from "./settings-projects.tsx";
import { Secrets } from "./settings-secrets.tsx";
import { SETTINGS_PARTS, settingsPart } from "./settings-parts.ts";
import type { SettingsPart } from "./settings-parts.ts";
import { VoiceSettings } from "./settings-voice.tsx";
import { Members } from "./settings-workspace.tsx";
import { isListed } from "./connector-rows.ts";
import { keepWorkspace } from "./workspace.ts";

const ICONS: Record<SettingsPart, () => ReactNode> = {
  models: ModelsIcon,
  connections: ConnectionsIcon,
  secrets: KeyIcon,
  details: DetailsIcon,
  projects: ProjectsIcon,
  members: MembersIcon,
  voice: VoiceIcon,
  platform: PlatformIcon,
};

/** What belongs together in the index, apart from the rest. */
const INDEX: ReadonlyArray<ReadonlyArray<SettingsPart>> = [
  ["models", "connections", "secrets", "details"],
  ["projects", "members"],
  ["voice", "platform"],
];

/**
 * Your sign-ins, keys, connections and secrets, whose values go in here and are never shown again. A phone shows the
 * index and then one part; a wider screen shows both.
 */
export function Settings({ part: asked }: { part: string | undefined }) {
  const narrow = useNarrow();
  const person = useRead(api.whoami);
  const signIns = useRead(api.signIns);
  const credentials = useRead(api.credentials);
  const connectors = useRead(api.connectors);
  const secrets = useRead(api.allSecrets);
  const details = useRead(api.details);
  const projects = useRead(api.projects);
  const workspace = useRead(api.workspace);
  useEffect(() => {
    if (workspace.value !== undefined) {
      keepWorkspace(workspace.value);
    }
  }, [workspace.value]);
  const part = settingsPart(asked) ?? (narrow ? undefined : "models");

  const github = credentials.value?.find(({ provider }) => provider === GITHUB);
  const connected = connectors.value?.filter(isListed).length;
  const counts: Partial<Record<SettingsPart, number | undefined>> = {
    models: signIns.value?.filter(({ signedIn }) => signedIn !== undefined).length,
    connections: connected === undefined ? undefined : connected + (github === undefined ? 0 : 1),
    secrets: secrets.value?.length,
    projects: projects.value?.length,
    members: workspace.value?.members.filter(({ disabled }) => !disabled).length,
    platform:
      credentials.value === undefined || signIns.value === undefined
        ? undefined
        : platformKeys(credentials.value, signIns.value).length,
  };

  const shown = (one: SettingsPart): ReactNode => {
    switch (one) {
      case "models":
        return <ModelSignIns signIns={signIns} />;
      case "connections":
        return <Connections connectors={connectors} credentials={credentials} />;
      case "secrets":
        return <Secrets secrets={secrets} addresses={details.value?.addresses} />;
      case "details":
        return <YourDetails details={details} />;
      case "projects":
        return <Projects projects={projects} />;
      case "members":
        return <Members workspace={workspace} />;
      case "voice":
        return <VoiceSettings />;
      case "platform":
        return <PlatformKeys credentials={credentials} signIns={signIns} />;
    }
  };

  return (
    <section className="chat" aria-label="Settings">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label={part === undefined ? "All agents" : "All settings"}
          onClick={() => back(part === undefined ? "/" : "/settings")}
        >
          <BackIcon />
        </button>
        <h1 className="shown">
          {narrow && part !== undefined ? SETTINGS_PARTS[part] : "Settings"}
        </h1>
      </header>
      <div className="scroll" key={part}>
        <div className="rows settings">
          {(!narrow || part === undefined) && (
            <nav className="settings-index" aria-label="Settings">
              {INDEX.map((parts) => (
                <div key={parts[0]} className="settings-card">
                  {parts.map((one) => (
                    <PartLink key={one} part={one} count={counts[one]} isCurrent={part === one} />
                  ))}
                </div>
              ))}
              {person.value !== undefined && (
                <p className="quiet">Signed in as {person.value.displayName}</p>
              )}
            </nav>
          )}
          {part !== undefined && <div className="settings-part">{shown(part)}</div>}
        </div>
      </div>
    </section>
  );
}

function PartLink({
  part,
  count,
  isCurrent,
}: {
  part: SettingsPart;
  count: number | undefined;
  isCurrent: boolean;
}) {
  const Icon = ICONS[part];
  const path = `/settings/${part}`;
  return (
    <a
      className="item-head"
      href={path}
      aria-current={isCurrent ? "page" : undefined}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(path, isCurrent);
        }
      }}
    >
      <Icon />
      <span className="what">{SETTINGS_PARTS[part]}</span>
      {count !== undefined && count > 0 && <span className="value quiet">{count}</span>}
      <ChevronIcon />
    </a>
  );
}
