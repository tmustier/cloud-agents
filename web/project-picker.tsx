import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { AddIcon } from "@earendil-works/elanor-icons-react/add";
import { AltRouteIcon } from "@earendil-works/elanor-icons-react/alt-route";
import { CodeIcon } from "@earendil-works/elanor-icons-react/code";
import { FolderIcon } from "@earendil-works/elanor-icons-react/folder";
import { FolderOffIcon } from "@earendil-works/elanor-icons-react/folder-off";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { useState } from "react";
import { flushSync } from "react-dom";
import { api } from "./api.ts";
import type { ProjectRow } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";
import type { PickRow } from "./picker.tsx";

/** Where a new agent starts: wherever what it is asked belongs, in a project, in a repository that becomes one, or in neither. */
export type Place =
  | { kind: "any" }
  | { kind: "none" }
  | { kind: "project"; id: string; name: string; repo?: string | undefined }
  | { kind: "repository"; repo: string };

export const NOWHERE: Place = { kind: "none" };
/** The app sorts what is said into threads there are and new ones. */
export const ANYWHERE: Place = { kind: "any" };

/** What tells one place from another, for remembering which was picked. */
export const placeKey = (place: Place): string =>
  place.kind === "none"
    ? ""
    : place.kind === "any"
      ? "any"
      : place.kind === "project"
        ? place.id
        : place.repo;

/** The places to offer: any, none, the projects, then the repositories that no project starts in. */
export function placesOf(
  projects: ReadonlyArray<ProjectRow>,
  repositories: ReadonlyArray<string>,
): Array<Place> {
  const taken = new Set(
    projects.flatMap(({ repo }) => (repo === undefined ? [] : [repo.toLowerCase()])),
  );
  return [
    ANYWHERE,
    NOWHERE,
    ...projects.map(({ id, name, repo }) => ({ kind: "project" as const, id, name, repo })),
    ...repositories.flatMap((repo) =>
      taken.has(repo.toLowerCase()) ? [] : [{ kind: "repository" as const, repo }],
    ),
  ];
}

export const nameOf = (place: Place): string =>
  place.kind === "any"
    ? "Choose for me"
    : place.kind === "none"
      ? "No project"
      : place.kind === "project"
        ? place.name
        : (place.repo.split("/").at(-1) ?? place.repo);

type PlaceRow = PickRow & { place: Place };

function rowOf(place: Place): PlaceRow {
  switch (place.kind) {
    case "any":
      return { key: "any", label: nameOf(place), icon: <AltRouteIcon />, place };
    case "none":
      return { key: "none", label: nameOf(place), icon: <FolderOffIcon />, place };
    case "project":
      return {
        key: `p ${place.id}`,
        label: place.name,
        ...(place.repo !== undefined && { note: place.repo }),
        icon: <FolderIcon />,
        place,
      };
    case "repository":
      return { key: `r ${place.repo}`, label: place.repo, icon: <CodeIcon />, place };
  }
}

/** Picks where a new agent starts, and makes a project to start it in. */
export function ProjectPicker({
  places,
  value,
  isFinding,
  className,
  onChange,
  onAdded,
  onNamed,
}: {
  /** In the order to offer them. */
  places: ReadonlyArray<Place> | undefined;
  value: Place;
  /** The one picked last is not known by name yet. */
  isFinding: boolean;
  className: string;
  onChange: (place: Place) => void;
  /** A project was made here, and is to be picked. */
  onAdded: (project: ProjectRow) => void;
  /** The question for a new project's name has gone. */
  onNamed: () => void;
}) {
  const [naming, setNaming] = useState<string>();
  return (
    <>
      <Picker
        label="Project"
        title="Project"
        className={className}
        opener={
          <>
            {isFinding ? <FolderIcon /> : rowOf(value).icon}
            <span className="gist">{isFinding ? "…" : nameOf(value)}</span>
            <UnfoldMoreIcon />
          </>
        }
        aside={<NewButton name="" onName={setNaming} />}
      >
        <Places places={places} value={value} onPick={onChange} onName={setNaming} />
      </Picker>
      {naming !== undefined && (
        <NewProject
          named={naming}
          onAdded={onAdded}
          onClose={() => {
            // The page behind a dialog takes no focus until that is gone.
            flushSync(() => setNaming(undefined));
            onNamed();
          }}
        />
      )}
    </>
  );
}

/** Closes the picker and asks for a new project, called `name` until that is changed. */
function NewButton({ name, onName }: { name: string; onName: (name: string) => void }) {
  const close = useClosePicker();
  return (
    <button
      type="button"
      className="picker-new"
      onClick={() => {
        close();
        onName(name);
      }}
    >
      <AddIcon />
      New project{name !== "" && ` “${name}”`}
    </button>
  );
}

function Places({
  places,
  value,
  onPick,
  onName,
}: {
  places: ReadonlyArray<Place> | undefined;
  value: Place;
  onPick: (place: Place) => void;
  onName: (name: string) => void;
}) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const rows = (places ?? [ANYWHERE, NOWHERE])
    .map(rowOf)
    .filter(({ label, note }) => matches(query, `${label} ${note ?? ""}`));
  const repositories = rows.filter(({ place }) => place.kind === "repository");
  return (
    <PickList
      search="Search projects and repositories"
      query={query}
      onQuery={setQuery}
      groups={[
        { rows: rows.filter(({ place }) => place.kind !== "repository") },
        ...(repositories.length === 0 ? [] : [{ label: "Repositories", rows: repositories }]),
      ]}
      value={rowOf(value).key}
      onPick={({ place }) => {
        onPick(place);
        close();
      }}
      empty={places === undefined ? "Loading…" : <NewButton name={query.trim()} onName={onName} />}
    />
  );
}

/** Asks for a name and makes a project of it, which has no repository until one is given in Settings. */
function NewProject({
  named,
  onAdded,
  onClose,
}: {
  named: string;
  onAdded: (project: ProjectRow) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(named);
  const action = useAction();
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="share"
      aria-label="New project"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => onAdded({ ...(await api.addProject({ name })), agents: 0 }))
            .then((added) => added && onClose());
        }}
      >
        <h2>New project</h2>
        <Input
          aria-label="Project name"
          placeholder="Project name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
        />
        <p className="quiet">
          A project groups agents, with or without a repository. You can share it, name it anew and
          give it a repository in Settings.
        </p>
        <Notice problem={action.problem} />
        <div className="share-acts">
          <Button type="submit" disabled={action.pending || name.trim() === ""}>
            Make it
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
