import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { Sharing } from "../src/sharing.ts";
import { api } from "./api.ts";
import type { ProjectRow } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";
import { Act, Item, Part } from "./settings-part.tsx";
import { Choices } from "./sharing.tsx";
import { hasOthers, PROMPT_WARNING, SHARING_CHOICES, useWorkspace } from "./workspace.ts";

/** What `open` holds while the form for a new project shows; no project has this id. */
const NEW = "/new";
const USUAL = "usual";

const ABOUT: Record<Sharing, string> = {
  private: "Only you, whatever the workspace’s choice is.",
  view: "Everyone in the workspace can read its agents, their files and their changes.",
  prompt: "Everyone in the workspace can also send them messages and stop a run.",
};

const labelOf = (sharing: Sharing | undefined): string | undefined =>
  SHARING_CHOICES.find((choice) => choice.sharing === sharing)?.label;

/** The reader's projects: what each is called, where its agents start and who else sees them. */
export function Projects() {
  const { value: projects, problem, refresh } = useRead(api.projects);
  const workspace = useWorkspace();
  const [open, setOpen] = useState<string>();
  const shares = hasOthers(workspace);
  return (
    <Part
      title="Projects"
      about="A project groups agents under one name in your list, with or without a repository. Put an agent in one from its menu."
    >
      <Notice problem={problem} />
      {projects === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {projects?.map((project) => (
        <Item
          key={project.id}
          name={project.name}
          state={[
            project.repo,
            `${project.agents} ${project.agents === 1 ? "agent" : "agents"}`,
            shares ? labelOf(project.sharing) : undefined,
          ]
            .filter(Boolean)
            .join(" · ")}
          acts={
            <>
              <button
                type="button"
                className="plain"
                onClick={() => setOpen(open === project.id ? undefined : project.id)}
              >
                Change
              </button>
              <Act
                label="Remove"
                isRisky
                run={async () => {
                  await api.removeProject(project.id);
                  await refresh();
                }}
              />
            </>
          }
        >
          {open === project.id && (
            <ProjectForm
              project={project}
              shares={shares}
              onSaved={refresh}
              onClose={() => setOpen(undefined)}
            />
          )}
        </Item>
      ))}
      {projects?.length === 0 && (
        <p className="quiet">None yet. Starting an agent in a repository makes one for it.</p>
      )}
      {projects !== undefined &&
        (open === NEW ? (
          <ProjectForm shares={shares} onSaved={refresh} onClose={() => setOpen(undefined)} />
        ) : (
          <button type="button" className="plain add" onClick={() => setOpen(NEW)}>
            New project
          </button>
        ))}
      <p className="quiet">Removing a project leaves its agents as they are, in no project.</p>
    </Part>
  );
}

/** A project's name, the repository its new agents start in, and who sees its agents. Without `project`, a new one. */
function ProjectForm({
  project,
  shares,
  onSaved,
  onClose,
}: {
  project?: ProjectRow;
  /** Whether there is anyone to share with. */
  shares: boolean;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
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
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        const change = {
          name,
          ...(repo !== (project?.repo ?? null) && { repo }),
          ...(sharing !== (project?.sharing ?? USUAL) && {
            sharing: sharing === USUAL ? null : sharing,
          }),
        };
        void action
          .run(async () => {
            await (project === undefined
              ? api.addProject(change)
              : api.changeProject(project.id, change));
            await onSaved();
          })
          .then((saved) => saved && onClose());
      }}
    >
      <label>
        <span>Name</span>
        <Input
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus={project === undefined}
        />
      </label>
      <div className="starts-in">
        <span>New agents in it start in</span>
        <RepositoryPicker repositories={repositories} value={repo} onChange={setRepo} />
      </div>
      {shares && (
        <>
          <Choices
            name={`Who sees the agents of ${project?.name ?? "the new project"}`}
            value={sharing}
            onChange={setSharing}
            disabled={action.pending}
            options={[
              {
                value: USUAL,
                label: "As the workspace says",
                about: "New agents in it are shared like any other. Those in it stay as they are.",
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
            project !== undefined && (
              <p className="quiet">
                This changes the {project.agents === 1 ? "agent" : `${project.agents} agents`} in it
                now, and the agents they started.
              </p>
            )}
          {sharing === "prompt" && project?.sharing !== "prompt" && (
            <p className="warning" role="alert">
              {PROMPT_WARNING}
            </p>
          )}
        </>
      )}
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={action.pending || name.trim() === ""}>
          {project === undefined ? "Make the project" : "Save"}
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
