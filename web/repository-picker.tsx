import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { ChevronIcon } from "./icons.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";

const NO_REPOSITORY = "No repository";
export const EVERY_REPOSITORY = "All repositories";

/** A GitHub repository, or none. */
export function RepositoryPicker({
  repositories,
  value,
  onChange,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onChange: (repo: string | null) => void;
}) {
  return (
    <Picker
      label="Repository"
      title="Repository"
      opener={
        <>
          <span className="gist">{value ?? NO_REPOSITORY}</span>
          <ChevronIcon />
        </>
      }
    >
      <OneRepository repositories={repositories} value={value} onPick={onChange} />
    </Picker>
  );
}

function OneRepository({
  repositories,
  value,
  onPick,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onPick: (repo: string | null) => void;
}) {
  const close = useClosePicker();
  return (
    <Repositories
      repositories={repositories}
      none={NO_REPOSITORY}
      value={value ?? NO_REPOSITORY}
      onPick={(repo) => {
        onPick(repo);
        close();
      }}
    />
  );
}

/** Several of the reader's repositories, or `null` for all of them. An empty list is one to choose yet. */
export function RepositoriesPicker({
  value,
  onChange,
  onClose,
}: {
  value: ReadonlyArray<string> | null;
  onChange: (repos: Array<string> | null) => void;
  onClose?: () => void;
}) {
  const [repositories, setRepositories] = useState<Array<string>>();
  useEffect(() => {
    api.repositories().then(
      (found) => setRepositories(found.map((one) => one.repo)),
      () => setRepositories([]),
    );
  }, []);
  return (
    <Picker
      label="Repositories"
      title="Repositories"
      onClose={onClose}
      aside={<Done />}
      opener={
        <>
          <span className="picked">
            {(value ?? [EVERY_REPOSITORY]).map((repo) => (
              <span key={repo} className="gist">
                {repo}
              </span>
            ))}
            {value?.length === 0 && <span className="gist quiet">Choose repositories</span>}
          </span>
          <ChevronIcon />
        </>
      }
    >
      <SeveralRepositories repositories={repositories} value={value} onChange={onChange} />
    </Picker>
  );
}

function Done() {
  const close = useClosePicker();
  return (
    <button type="button" className="picker-new" onClick={close}>
      Done
    </button>
  );
}

function SeveralRepositories({
  repositories,
  value,
  onChange,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: ReadonlyArray<string> | null;
  onChange: (repos: Array<string> | null) => void;
}) {
  const [atFirst] = useState(value ?? []);
  return (
    <Repositories
      repositories={
        repositories && [...atFirst, ...repositories.filter((repo) => !atFirst.includes(repo))]
      }
      none={EVERY_REPOSITORY}
      value={value ?? [EVERY_REPOSITORY]}
      onPick={(repo) => {
        if (repo === null) {
          onChange(null);
        } else if (value?.includes(repo)) {
          onChange(value.filter((one) => one !== repo));
        } else {
          onChange([...(value ?? []), repo]);
        }
      }}
    />
  );
}

function Repositories({
  repositories,
  none,
  value,
  onPick,
}: {
  repositories: ReadonlyArray<string> | undefined;
  /** What the row above them says, which picks `null`. */
  none: string;
  value: string | ReadonlyArray<string>;
  onPick: (repo: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const rows = [none, ...(repositories ?? [])].flatMap((repo) =>
    matches(query, repo) ? { key: repo, label: repo } : [],
  );
  return (
    <PickList
      search="Search repositories"
      query={query}
      onQuery={setQuery}
      groups={[{ rows }]}
      value={value}
      onPick={({ key }) => onPick(key === none ? null : key)}
      empty={repositories === undefined ? "Loading…" : "No repository matches."}
    />
  );
}
