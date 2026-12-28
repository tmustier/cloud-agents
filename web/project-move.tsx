import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { Sharing } from "../src/sharing.ts";
import { Loading } from "./cloud.tsx";
import { api } from "./api.ts";
import type { ProjectRow, Workspace } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Choices } from "./sharing.tsx";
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

/** Asks which project an agent goes to, and makes one for it when asked. */
export function MoveDialog({
  agent,
  current,
  workspace,
  onMoved,
  onClose,
}: {
  agent: string;
  /** The id of the project it is in. */
  current: string | undefined;
  workspace: Workspace | undefined;
  onMoved: () => Promise<void>;
  onClose: () => void;
}) {
  const { value: projects, problem } = useRead(api.projects);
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
      aria-label="Move to a project"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => {
              const to =
                chosen === NEW ? (await api.addProject({ name })).id : (target?.id ?? null);
              await api.move(agent, to);
              await onMoved();
            })
            .then((moved) => moved && onClose());
        }}
      >
        <h2>Move to a project</h2>
        <Notice problem={problem} />
        {projects === undefined && problem === undefined && <Loading />}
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
        <p className="quiet">
          The whole family moves together, including parents and children. Each keeps its
          repository.{" "}
          {chosen !== (current ?? NONE) && hasOthers(workspace) && (
            <>This replaces their sharing settings. {sharedAs(workspace, target)}</>
          )}
        </p>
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
            Move
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
