import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { AddIcon } from "@earendil-works/elanor-icons-react/add";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { useState } from "react";
import { flushSync } from "react-dom";
import { api } from "./api.ts";
import type { ProfileRow } from "./api.ts";
import { useAction } from "./hooks.ts";
import { ProfilesIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";
import { matches, Picker, PickList, useClosePicker } from "./picker.tsx";
import type { PickRow } from "./picker.tsx";

const PROFILE_NAME = /^[a-zA-Z0-9-]{3,32}$/;
const NAME_HINT = "3 to 32 letters, digits or hyphens, e.g. claude";

type ChoiceRow = PickRow & { profile: string | undefined };

/** Picks a saved Chrome profile for a new sandbox agent, or creates one inline. */
export function ProfilePicker({
  profiles,
  value,
  className,
  onChange,
  onAdded,
  onNamed,
}: {
  profiles: ReadonlyArray<ProfileRow>;
  value: string | undefined;
  className: string;
  onChange: (profile: string | undefined) => void;
  onAdded: (profile: ProfileRow) => void;
  onNamed: () => void;
}) {
  const [naming, setNaming] = useState<string>();
  return (
    <>
      <Picker
        label="Chrome profile"
        title="Chrome profile"
        className={className}
        opener={
          <>
            <ProfilesIcon />
            <span className={value === undefined ? "gist quiet" : "gist"}>
              {value ?? "No Chrome profile"}
            </span>
            <UnfoldMoreIcon />
          </>
        }
        aside={<NewProfileButton name="" onName={setNaming} />}
      >
        <ProfileList profiles={profiles} value={value} onPick={onChange} onName={setNaming} />
      </Picker>
      {naming !== undefined && (
        <NewProfileDialog
          named={naming}
          onAdded={onAdded}
          onClose={() => {
            flushSync(() => setNaming(undefined));
            onNamed();
          }}
        />
      )}
    </>
  );
}

function NewProfileButton({ name, onName }: { name: string; onName: (name: string) => void }) {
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
      New profile{name !== "" && ` “${name}”`}
    </button>
  );
}

function ProfileList({
  profiles,
  value,
  onPick,
  onName,
}: {
  profiles: ReadonlyArray<ProfileRow>;
  value: string | undefined;
  onPick: (profile: string | undefined) => void;
  onName: (name: string) => void;
}) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const all: Array<ChoiceRow> = [
    { key: "none", label: "No Chrome profile", icon: <ProfilesIcon />, profile: undefined },
    ...profiles.map(({ name }) => ({
      key: `p ${name}`,
      label: name,
      icon: <ProfilesIcon />,
      profile: name,
    })),
  ];
  const shown = all.filter((row) => matches(query, row.label));
  return (
    <PickList
      search="Find a Chrome profile"
      query={query}
      onQuery={setQuery}
      groups={[{ rows: shown }]}
      value={value === undefined ? "none" : `p ${value}`}
      onPick={(row) => {
        close();
        onPick(row.profile);
      }}
      empty={
        <div className="picker-empty">
          <p className="quiet">No matching Chrome profile.</p>
          {query.trim() !== "" && <NewProfileButton name={query.trim()} onName={onName} />}
        </div>
      }
    />
  );
}

function NewProfileDialog({
  named,
  onAdded,
  onClose,
}: {
  named: string;
  onAdded: (profile: ProfileRow) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(named);
  const action = useAction();
  const trimmed = name.trim();
  const isValid = PROFILE_NAME.test(trimmed);
  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="share"
      aria-label="New Chrome profile"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action
            .run(async () => {
              const created = await api.createProfile(trimmed);
              onAdded(created);
            })
            .then((done) => done && onClose());
        }}
      >
        <h2>New Chrome profile</h2>
        <Input
          aria-label="Profile name"
          placeholder="claude"
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
        />
        <p className="quiet">{NAME_HINT}</p>
        <Notice problem={action.problem} />
        <div className="share-acts">
          <Button type="submit" disabled={action.pending || !isValid}>
            Create
          </Button>
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
