import { useState } from "react";
import { ChevronIcon } from "./icons.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";

const NONE = "No repository";

/** Where a project's new agents start: a GitHub repository, or an empty folder. */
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
          <span className="gist">{value ?? NONE}</span>
          <ChevronIcon />
        </>
      }
    >
      <Repositories repositories={repositories} value={value} onPick={onChange} />
    </Picker>
  );
}

function Repositories({
  repositories,
  value,
  onPick,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onPick: (repo: string | null) => void;
}) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const rows = [NONE, ...(repositories ?? [])].flatMap((repo) =>
    matches(query, repo) ? { key: repo, label: repo } : [],
  );
  return (
    <PickList
      search="Search repositories"
      query={query}
      onQuery={setQuery}
      groups={[{ rows }]}
      value={value ?? NONE}
      onPick={({ key }) => {
        onPick(key === NONE ? null : key);
        close();
      }}
      empty={repositories === undefined ? "Loading…" : "No repository matches."}
    />
  );
}
