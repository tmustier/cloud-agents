import { Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import { PROFILES_DISABLED } from "../src/profile-archive.ts";
import { answers, keepProfile } from "./answers.ts";
import { api } from "./api.ts";
import type { ProfileRow } from "./api.ts";
import { Notice } from "./notice.tsx";
import { Act, Group, Item, SaveForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

const PROFILE_NAME = /^[a-zA-Z0-9-]{3,32}$/;
const NAME_HINT = "3 to 32 letters, digits or hyphens, e.g. claude";

/** Saved sandbox Chrome profiles (cookies and site data encrypted in R2). */
export function ChromeProfiles({ profiles: read }: { profiles: Answered<Array<ProfileRow>> }) {
  const { value: profiles, problem } = read;
  if (problem?.text === PROFILES_DISABLED) {
    return (
      <p className="quiet">
        Chrome profiles are turned off on this deployment. Set <code>PROFILE_KEY</code> to 32 random
        hex bytes to enable them.
      </p>
    );
  }
  return (
    <>
      <Notice problem={read.problem} />
      {profiles !== undefined && (
        <Group
          label="Chrome profiles"
          note={
            profiles.length === 0
              ? "Sign in once in a sandbox Desktop, then reuse the profile across cloud agents. Anything running in a sandbox with a profile can use its sign-ins."
              : "Anything running in a sandbox with a profile can use its sign-ins. If two sandboxes run the same profile at once, the last save wins."
          }
        >
          {profiles.map((profile) => (
            <Item key={profile.name} name={profile.name}>
              {() => (
                <>
                  <p className="quiet">
                    Restores cookies and site data into sandbox Chrome, and saves changes every two
                    minutes and on stop.
                  </p>
                  <Act
                    label="Delete"
                    isRisky
                    warning="Deletes saved cookies and sign-ins for this profile."
                    run={async () => {
                      await api.deleteProfile(profile.name);
                      answers.profiles.change((all) =>
                        all.filter(({ name }) => name !== profile.name),
                      );
                      void answers.profiles.refresh();
                    }}
                  />
                </>
              )}
            </Item>
          ))}
          <Item name="New profile" isAdd>
            {(close) => <ProfileForm onSaved={close} />}
          </Item>
        </Group>
      )}
    </>
  );
}

function ProfileForm({ onSaved }: { onSaved: () => void }) {
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const valid = PROFILE_NAME.test(trimmed) ? trimmed : undefined;
  return (
    <SaveForm
      label="Create"
      isReady={valid !== undefined}
      save={async () => {
        if (valid === undefined) {
          throw new Error(NAME_HINT);
        }
        const saved = await api.createProfile(valid);
        keepProfile(saved);
      }}
      onSaved={onSaved}
    >
      <label>
        <span>Name</span>
        <Input
          autoComplete="off"
          placeholder="claude"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="quiet">{NAME_HINT}</p>
    </SaveForm>
  );
}
