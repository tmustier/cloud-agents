import { SearchableDropdown } from "@earendil-works/elanor-react";
import { useRef } from "react";
import { ChevronIcon } from "./icons.tsx";

const NONE = "No repository";

/** Where a new agent starts: a GitHub repository, or an empty folder. */
export function RepositoryPicker({
  repositories,
  value,
  isFinding = false,
  withOwner = false,
  onChange,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  /** The one picked last is not known by name yet. */
  isFinding?: boolean;
  /** Shows the one picked as `owner/name`, where there is room for it. */
  withOwner?: boolean;
  onChange: (repo: string | null) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <SearchableDropdown.Root
      items={[NONE, ...(repositories ?? [])]}
      value={value ?? NONE}
      autoHighlight
      onValueChange={(next: string | null) => onChange(next === NONE ? null : next)}
    >
      <SearchableDropdown.Trigger
        aria-label="Repository"
        variant="ghost"
        density="compact"
        className="pick"
      >
        <span className="gist">
          {isFinding ? "…" : ((withOwner ? value : value?.split("/").at(-1)) ?? NONE)}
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
                placeholder="Search repositories"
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
