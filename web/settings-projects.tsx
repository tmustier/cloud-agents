import "./workspace.css";
import { Input } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { useSections } from "./agent-list.tsx";
import { projectsIn } from "./sections.ts";
import type { Sharing } from "../src/sharing.ts";
import { isSizeChoice, SIZE_CHOICES } from "../src/sandbox-size.ts";
import type { SizeChoice } from "../src/sandbox-size.ts";
import { answers, keepProject } from "./answers.ts";
import { api } from "./api.ts";
import type { ProjectRow } from "./api.ts";
import { useAnswer } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";
import { Act, Group, Item, SaveForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";
import { Choices } from "./sharing.tsx";
import { hasOthers, PROMPT_WARNING, SHARING_CHOICES, useWorkspace } from "./workspace.ts";

const USUAL = "usual";

const SIZES: Record<SizeChoice, string> = {
  "2gb": "2 GB",
  "3gb": "3 GB",
  "4gb": "4 GB",
  "6gb": "6 GB",
  "8gb": "8 GB, 4 CPUs",
  "16gb": "16 GB, 8 CPUs",
};

const ABOUT: Record<Sharing, string> = {
  private: "Only you.",
  view: "Everyone can read its agents, their files and changes.",
  prompt: "Everyone can also message and stop them.",
};

const labelOf = (sharing: Sharing | undefined): string | undefined =>
  SHARING_CHOICES.find((choice) => choice.sharing === sharing)?.label;

/** The reader's projects: what each is called, where its agents start and who else sees them. */
export function Projects({
  projects: read,
  agents,
}: {
  projects: Answered<Array<ProjectRow>>;
  agents: ReadonlyArray<AgentRow> | undefined;
}) {
  const { sections } = useSections(agents);
  const counts = new Map(projectsIn(sections).map(({ id, count }) => [id, count]));
  const { value: projects } = read;
  const shares = hasOthers(useWorkspace());
  return (
    <>
      <Notice problem={read.problem} />
      {projects !== undefined && (
        <Group
          label="Projects"
          note={
            projects.length === 0
              ? "Starting an agent in a repository makes a project for it."
              : undefined
          }
        >
          {projects.map((project) => {
            const count = counts.get(project.id) ?? 0;
            const detail = [project.repo, shares ? labelOf(project.sharing) : undefined]
              .filter(Boolean)
              .join(" · ");
            return (
              <Item
                key={project.id}
                name={project.name}
                detail={detail === "" ? undefined : detail}
                value={
                  agents === undefined ? undefined : `${count} ${count === 1 ? "agent" : "agents"}`
                }
              >
                {(close) => (
                  <ProjectForm
                    project={project}
                    shares={shares}
                    onSaved={close}
                    beside={
                      <Act
                        label="Remove"
                        confirmLabel="Remove project"
                        isRisky
                        warning={<Affected project={project} removing />}
                        run={async () => {
                          await api.removeProject(project.id);
                          answers.projects.change((all) =>
                            all.filter(({ id }) => id !== project.id),
                          );
                          void answers.projects.refresh();
                        }}
                      />
                    }
                  />
                )}
              </Item>
            );
          })}
          <Item name="New project" isAdd>
            {(close) => <ProjectForm shares={shares} onSaved={close} />}
          </Item>
        </Group>
      )}
    </>
  );
}

function Affected({ project, removing = false }: { project: ProjectRow; removing?: boolean }) {
  const { value, problem, refresh } = useAnswer(answers.agentsOf(project.id));
  const names = value?.slice(0, 10) ?? [];
  return (
    <div className="quiet">
      {removing && `Remove ${project.name}? `}
      {problem !== undefined ? (
        <Notice problem={problem} retry={() => void refresh()} />
      ) : value === undefined ? (
        "Loading agents…"
      ) : value.length === 0 ? (
        removing ? (
          "It has no agents."
        ) : (
          "This applies to new agents only."
        )
      ) : (
        <>
          {removing
            ? `${value.length === 1 ? "1 agent" : `All ${value.length} agents`} will move to No project. Everyone keeps the access they have now.`
            : `This changes access to ${value.length === 1 ? "1 agent" : `all ${value.length} agents`} in the project.`}
          <details className="affected-agents">
            <summary>Show them</summary>
            <ul>
              {names.map(({ name, archived, child }, index) => (
                <li key={index}>
                  {name}
                  {child && " (child)"}
                  {archived && " (archived)"}
                </li>
              ))}
            </ul>
            {value.length > names.length && `and ${value.length - names.length} more`}
          </details>
        </>
      )}
    </div>
  );
}

/** A project's name, the repository its new agents start in, their sandboxes, and who sees them. Without `project`, a new one. */
function ProjectForm({
  project,
  shares,
  onSaved,
  beside,
}: {
  project?: ProjectRow;
  /** Whether there is anyone to share with. */
  shares: boolean;
  onSaved: () => void;
  beside?: ReactNode;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [repo, setRepo] = useState(project?.repo ?? null);
  const [sharing, setSharing] = useState<Sharing | typeof USUAL>(project?.sharing ?? USUAL);
  const [size, setSize] = useState(project?.sandboxSize ?? null);
  const [repositories, setRepositories] = useState<Array<string>>();
  useEffect(() => {
    api.repositories().then(
      (found) => setRepositories(found.map((one) => one.repo)),
      () => setRepositories([]),
    );
  }, []);
  return (
    <SaveForm
      label={project === undefined ? "Create" : "Save"}
      isReady={name.trim() !== ""}
      save={async () => {
        const change = {
          name,
          ...(repo !== (project?.repo ?? null) && { repo }),
          ...(sharing !== (project?.sharing ?? USUAL) && {
            sharing: sharing === USUAL ? null : sharing,
          }),
          ...(size !== (project?.sandboxSize ?? null) && { sandboxSize: size }),
        };
        const saved =
          project === undefined
            ? await api.addProject(change)
            : await api.changeProject(project.id, change);
        keepProject(saved);
      }}
      onSaved={onSaved}
      beside={beside}
    >
      <label>
        <span>Name</span>
        <Input autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <div className="starts-in">
        <span>Repository</span>
        <RepositoryPicker repositories={repositories} value={repo} onChange={setRepo} />
      </div>
      <label>
        <span>Sandbox size</span>
        <select
          value={size ?? ""}
          onChange={(event) =>
            setSize(isSizeChoice(event.target.value) ? event.target.value : null)
          }
        >
          <option value="">Automatic</option>
          {SIZE_CHOICES.map((choice) => (
            <option key={choice} value={choice}>
              {SIZES[choice]}
            </option>
          ))}
        </select>
      </label>
      {size !== null && (
        <p className="quiet">
          For its agents’ next starts. Larger sandboxes cost more on Cloudflare, also while idle.
        </p>
      )}
      {shares && (
        <>
          <Choices
            name={`Who sees the agents of ${project?.name ?? "the new project"}`}
            value={sharing}
            onChange={setSharing}
            options={[
              {
                value: USUAL,
                label: "Workspace default",
                about: undefined,
              },
              ...SHARING_CHOICES.map((choice) => ({
                value: choice.sharing,
                label: choice.label,
                about: ABOUT[choice.sharing],
              })),
            ]}
          />
          {sharing !== USUAL &&
            sharing !== (project?.sharing ?? USUAL) &&
            project !== undefined && <Affected project={project} />}
          {sharing === "prompt" && project?.sharing !== "prompt" && (
            <p className="warning" role="alert">
              {PROMPT_WARNING}
            </p>
          )}
        </>
      )}
    </SaveForm>
  );
}
