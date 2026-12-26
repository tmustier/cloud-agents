import { SearchableDropdown } from "@earendil-works/elanor-react";
import { useRef } from "react";
import { ChevronIcon } from "./icons.tsx";

const NONE = "No repository";

/** Where a new agent starts: a GitHub repository, or an empty folder. With `ask`, a repository has to be picked. */
export function RepositoryPicker({
  repositories,
  value,
  onChange,
  ask,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onChange: (repo: string | null) => void;
  /** What stands there until one is picked, where none is no choice. */
  ask?: string;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <SearchableDropdown.Root
      items={ask === undefined ? [NONE, ...(repositories ?? [])] : (repositories ?? [])}
      value={value ?? (ask === undefined ? NONE : null)}
      autoHighlight
      onValueChange={(next: string | null) => onChange(next === NONE ? null : next)}
    >
      <SearchableDropdown.Trigger
        aria-label={ask ?? "Repository"}
        variant="ghost"
        density="compact"
        className="pick"
      >
        <span className="gist">
          {ask === undefined ? (value?.split("/").at(-1) ?? NONE) : (value ?? ask)}
        </span>
        <ChevronIcon />
      </SearchableDropdown.Trigger>
      <SearchableDropdown.Portal>
        <SearchableDropdown.Positioner>
          <SearchableDropdown.Popup
            ref={popup}
            aria-label="Choose a repository"
            // A focused search raises a phone's keyboard over the list.
            initialFocus={window.matchMedia("(pointer: coarse)").matches ? popup : undefined}
          >
            <SearchableDropdown.InputGroup>
              <SearchableDropdown.Input
                aria-label="Search repositories"
                placeholder={ask === undefined ? "Search repositories" : "Search"}
              />
            </SearchableDropdown.InputGroup>
            <SearchableDropdown.Empty>
              {repositories === undefined ? "Loading…" : "No repository matches."}
            </SearchableDropdown.Empty>
            <SearchableDropdown.List aria-label="Repositories">
              {(repo: string) => (
                <SearchableDropdown.Item key={repo} value={repo}>
                  {repo}
                  <SearchableDropdown.ItemIndicator />
                </SearchableDropdown.Item>
              )}
            </SearchableDropdown.List>
          </SearchableDropdown.Popup>
        </SearchableDropdown.Positioner>
      </SearchableDropdown.Portal>
    </SearchableDropdown.Root>
  );
}
