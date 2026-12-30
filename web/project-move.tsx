import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { Sharing } from "../src/sharing.ts";
import { useListWrites } from "./list-writes.ts";
import { answers, keepProject } from "./answers.ts";
import { api } from "./api.ts";
import type { ProjectRow, Workspace } from "./api.ts";
import { useAction, useAnswer } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Choices, ChoicesCover } from "./sharing.tsx";
import { hasOthers } from "./workspace.ts";

const NONE = "none";
const NEW = "new";

const THERE: Record<Sharing, string> = {
  private: "It will be private there.",
  view: "The workspace will be able to read it there.",
  prompt: "The workspace will be able to prompt it there.",
};

/** How an agent put in `project`, or in none, is shared; nothing while there is nobody to share with. */
function sharedAs(
  workspace: Workspace | undefined,
  project: ProjectRow | undefined,
): string | undefined {
  const sharing = project?.sharing ?? workspace?.sharing;
  return !hasOthers(workspace) || sharing === undefined ? undefined : THERE[sharing];
}

/** Asks which project an agent goes to. */
export function MoveDialog({
  agent,
  current,
  workspace,
  onClose,
}: {
  agent: string;
  /** The id of the project it is in. */
  current: string | undefined;
  workspace: Workspace | undefined;
  onClose: () => void;
}) {
  const writes = useListWrites();
  return (
    <ProjectDialog
      title="Move to a project"
      act="Move"
      current={current}
      save={(project) => writes.move(agent, project)}
      onClose={onClose}
      note={(target, isChanged) => (
        <>
          The whole family moves together, including parents and children. Each keeps its
          repository.{" "}
          {isChanged && hasOthers(workspace) && (
            <>This replaces their sharing settings. {sharedAs(workspace, target)}</>
          )}
        </>
      )}
    />
  );
}

/** Asks for a project, and makes one when asked. */
export function ProjectDialog({
  title,
  act,
  current,
  save,
  note,
  onClose,
}: {
  title: string;
  act: "Move" | "Save";
  /** The id of the project it is in. */
  current: string | undefined;
  save: (project: Pick<ProjectRow, "id" | "name"> | undefined) => Promise<void>;
  note: (target: ProjectRow | undefined, isChanged: boolean) => ReactNode;
  onClose: () => void;
}) {
  const { value: projects, problem } = useAnswer(answers.projects);
  const [chosen, setChosen] = useState(current ?? NONE);
  const [name, setName] = useState("");
  const action = useAction();
  const target = projects?.find((project) => project.id === chosen);
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="share"
      aria-label={title}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => {
              if (chosen === NEW) {
                const project = await api.addProject({ name });
                keepProject(project);
                setChosen(project.id);
                await save({ id: project.id, name: project.name });
              } else {
                await save(target && { id: target.id, name: target.name });
              }
            })
            .then((saved) => saved && onClose());
        }}
      >
        <h2>{title}</h2>
        <Notice problem={problem} />
        {projects === undefined && problem === undefined && <ChoicesCover rows={5} />}
        {projects !== undefined && (
          <Choices
            name="Project"
            value={chosen}
            onChange={setChosen}
            disabled={action.pending}
            options={[
              { value: NONE, label: "No project" },
              ...projects.map((project) => ({
                value: project.id,
                label: project.name,
                about: project.repo,
              })),
              { value: NEW, label: "New project" },
            ]}
          />
        )}
        {chosen === NEW && (
          <Input
            aria-label="The new project’s name"
            placeholder="Project name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoFocus
          />
        )}
        <p className="quiet">{note(target, chosen !== (current ?? NONE))}</p>
        <Notice problem={action.problem} />
        <div className="share-acts">
          <Button
            type="submit"
            disabled={
              action.pending ||
              projects === undefined ||
              chosen === (current ?? NONE) ||
              (chosen === NEW && name.trim() === "")
            }
          >
            {action.pending ? (act === "Move" ? "Moving…" : "Saving…") : act}
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
