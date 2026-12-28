import { useState } from "react";
import { ChevronIcon } from "./icons.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";

/** A GitHub repository, or none, which is called `none`. */
export function RepositoryPicker({
  repositories,
  value,
  onChange,
  none = "No repository",
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onChange: (repo: string | null) => void;
  none?: string;
}) {
  return (
    <Picker
      label="Repository"
      title="Repository"
      opener={
        <>
          <span className="gist">{value ?? none}</span>
          <ChevronIcon />
        </>
      }
    >
      <Repositories repositories={repositories} value={value} onPick={onChange} none={none} />
    </Picker>
  );
}

function Repositories({
  repositories,
  value,
  onPick,
  none,
}: {
  repositories: ReadonlyArray<string> | undefined;
  value: string | null;
  onPick: (repo: string | null) => void;
  none: string;
}) {
  const close = useClosePicker();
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
      value={value ?? none}
      onPick={({ key }) => {
        onPick(key === none ? null : key);
        close();
      }}
      empty={repositories === undefined ? "Loading…" : "No repository matches."}
    />
  );
}
