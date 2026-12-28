import { Button, Input, SearchableDropdown } from "@earendil-works/elanor-react";
import { useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import type { ProjectRow } from "./api.ts";
import { useAction } from "./hooks.ts";
import { ChevronIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

/** Where a new agent starts: in a project, in a repository that becomes one, or in neither. */
export type Place =
  | { kind: "none" }
  | { kind: "project"; id: string; name: string; repo?: string | undefined }
  | { kind: "repository"; repo: string };

type Row = { key: string; label: string; note?: string; place: Place | undefined };

export const NOWHERE: Place = { kind: "none" };

/** What tells one place from another, for remembering which was picked. */
export const placeKey = (place: Place): string =>
  place.kind === "none" ? "" : place.kind === "project" ? place.id : place.repo;

/** The places to offer: none, the projects, then the repositories that no project starts in. */
export function placesOf(
  projects: ReadonlyArray<ProjectRow>,
  repositories: ReadonlyArray<string>,
): Array<Place> {
  const taken = new Set(
    projects.flatMap(({ repo }) => (repo === undefined ? [] : [repo.toLowerCase()])),
  );
  return [
    NOWHERE,
    ...projects.map(({ id, name, repo }) => ({ kind: "project" as const, id, name, repo })),
    ...repositories.flatMap((repo) =>
      taken.has(repo.toLowerCase()) ? [] : [{ kind: "repository" as const, repo }],
    ),
  ];
}

export const nameOf = (place: Place): string =>
  place.kind === "none"
    ? "No project"
    : place.kind === "project"
      ? place.name
      : (place.repo.split("/").at(-1) ?? place.repo);

function rowOf(place: Place): Row {
  if (place.kind === "repository") {
    return { key: `r ${place.repo}`, label: place.repo, note: "Repository", place };
  }
  return {
    key: `p ${placeKey(place)}`,
    label: nameOf(place),
    ...(place.kind === "project" && place.repo !== undefined && { note: place.repo }),
    place,
  };
}

const NEW: Row = { key: "new", label: "New project…", place: undefined };

/** Picks where a new agent starts, and makes a project to start it in. */
export function ProjectPicker({
  places,
  value,
  isFinding = false,
  label,
  onChange,
  onAdded,
}: {
  places: ReadonlyArray<Place> | undefined;
  value: Place;
  /** The one picked last is not known by name yet. */
  isFinding?: boolean;
  /** Said on the button instead of what is picked. */
  label?: string;
  onChange: (place: Place) => void;
  /** A project was made here, and is to be picked. */
  onAdded: (project: ProjectRow) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const [isNaming, setNaming] = useState(false);
  const rows = useMemo(() => [...(places ?? [NOWHERE]).map(rowOf), NEW], [places]);
  return (
    <>
      <SearchableDropdown.Root
        items={rows}
        value={rows.find((row) => row.key === rowOf(value).key) ?? null}
        itemToStringLabel={(row: Row) => `${row.label} ${row.note ?? ""}`}
        autoHighlight
        onValueChange={(next: Row | null) => {
          if (next?.place === undefined) {
            setNaming(next !== null);
          } else {
            onChange(next.place);
          }
        }}
      >
        <SearchableDropdown.Trigger
          aria-label="Project"
          variant="ghost"
          density="compact"
          className="pick"
        >
          <span className="gist">{label ?? (isFinding ? "…" : nameOf(value))}</span>
          <ChevronIcon />
        </SearchableDropdown.Trigger>
        <SearchableDropdown.Portal>
          <SearchableDropdown.Positioner>
            <SearchableDropdown.Popup
              ref={popup}
              aria-label="Choose a project"
              // A focused search raises a phone's keyboard over the list.
              initialFocus={window.matchMedia("(pointer: coarse)").matches ? popup : undefined}
            >
              <SearchableDropdown.InputGroup>
                <SearchableDropdown.Input
                  aria-label="Search projects and repositories"
                  placeholder="Search projects and repositories"
                />
              </SearchableDropdown.InputGroup>
              <SearchableDropdown.Empty>
                {places === undefined ? "Loading…" : "No project or repository matches."}
              </SearchableDropdown.Empty>
              <SearchableDropdown.List aria-label="Projects and repositories">
                {(row: Row) => (
                  <SearchableDropdown.Item key={row.key} value={row} className="place">
                    <span>{row.label}</span>
                    {row.note !== undefined && <span className="quiet">{row.note}</span>}
                    <SearchableDropdown.ItemIndicator />
                  </SearchableDropdown.Item>
                )}
              </SearchableDropdown.List>
            </SearchableDropdown.Popup>
          </SearchableDropdown.Positioner>
        </SearchableDropdown.Portal>
      </SearchableDropdown.Root>
      {isNaming && <NewProject onAdded={onAdded} onClose={() => setNaming(false)} />}
    </>
  );
}

/** Asks for a name and makes a project of it, which has no repository until one is given in Settings. */
function NewProject({
  onAdded,
  onClose,
}: {
  onAdded: (project: ProjectRow) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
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
