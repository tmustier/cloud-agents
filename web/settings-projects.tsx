import "./workspace.css";
import { Input } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Sharing } from "../src/sharing.ts";
import { api } from "./api.ts";
import type { ProjectRow } from "./api.ts";
import { useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";
import { Act, Group, Item, SaveForm, Unread } from "./settings-part.tsx";
import type { Read } from "./settings-part.tsx";
import { Choices } from "./sharing.tsx";
import { hasOthers, PROMPT_WARNING, SHARING_CHOICES, useWorkspace } from "./workspace.ts";

const USUAL = "usual";

const ABOUT: Record<Sharing, string> = {
  private: "Only you.",
  view: "Everyone can read its agents, their files and changes.",
  prompt: "Everyone can also message and stop them.",
};

const labelOf = (sharing: Sharing | undefined): string | undefined =>
  SHARING_CHOICES.find((choice) => choice.sharing === sharing)?.label;

/** The reader's projects: what each is called, where its agents start and who else sees them. */
export function Projects({ projects: read }: { projects: Read<Array<ProjectRow>> }) {
  const { value: projects, refresh } = read;
  const shares = hasOthers(useWorkspace());
  return (
    <>
      <Unread of={read} />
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
            const detail = [project.repo, shares ? labelOf(project.sharing) : undefined]
              .filter(Boolean)
              .join(" · ");
            return (
              <Item
                key={project.id}
                name={project.name}
                detail={detail === "" ? undefined : detail}
                value={`${project.agents} ${project.agents === 1 ? "family" : "families"}`}
              >
                {(close) => (
                  <ProjectForm
                    project={project}
                    shares={shares}
                    refresh={refresh}
                    onSaved={close}
                    beside={
                      <Act
                        label="Remove"
                        isRisky
                        warning={<Affected project={project} removing />}
                        run={async () => {
                          await api.removeProject(project.id);
                          await refresh();
                        }}
                      />
                    }
                  />
                )}
              </Item>
            );
          })}
          <Item name="New project" isAdd>
            {(close) => <ProjectForm shares={shares} refresh={refresh} onSaved={close} />}
          </Item>
        </Group>
      )}
    </>
  );
}

function Affected({ project, removing = false }: { project: ProjectRow; removing?: boolean }) {
  const { value, problem, refresh } = useRead(
    useCallback(() => api.affectedAgents(project.id), [project.id]),
  );
  const families = value?.filter(({ child, archived }) => !child && !archived).length;
  const empty = value?.length === 0;
  return (
    <div className="quiet">
      {removing ? (
        <>
          Remove {project.name}?{" "}
          {empty
            ? "It has no agents."
            : "Its agents move to No project. Everyone keeps the access they have now."}
        </>
      ) : empty ? (
        "This applies to new agents only."
      ) : (
        "This also changes access to the agents already in the project."
      )}
      {problem !== undefined ? (
        <Notice problem={problem} retry={() => void refresh()} />
      ) : value === undefined ? (
        <p>Loading agents…</p>
      ) : (
        value.length > 0 && (
          <details className="affected-agents">
            <summary>
              {value.length} {value.length === 1 ? "agent" : "agents"} · {families} active{" "}
              {families === 1 ? "family" : "families"}
            </summary>
            {value.map(({ name, archived, child }, index) => (
              <div key={index}>
                {name}
                {child && " (child)"}
                {archived && " (archived)"}
              </div>
            ))}
          </details>
        )
      )}
    </div>
  );
}

/** A project's name, the repository its new agents start in, and who sees its agents. Without `project`, a new one. */
function ProjectForm({
  project,
  shares,
  refresh,
  onSaved,
  beside,
}: {
  project?: ProjectRow;
  /** Whether there is anyone to share with. */
  shares: boolean;
  refresh: () => Promise<void>;
  onSaved: () => void;
  beside?: ReactNode;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [repo, setRepo] = useState(project?.repo ?? null);
  const [sharing, setSharing] = useState<Sharing | typeof USUAL>(project?.sharing ?? USUAL);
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
        };
        await (project === undefined
          ? api.addProject(change)
          : api.changeProject(project.id, change));
        await refresh();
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
