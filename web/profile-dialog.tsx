import "./workspace.css";
import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import { PROFILES_DISABLED } from "../src/profile-archive.ts";
import { Loading } from "./cloud.tsx";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import type { ProfileRow } from "./api.ts";
import { useAction, useAnswer } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Choices } from "./sharing.tsx";

const NONE = "none";
const NEW = "new";
const PROFILE_NAME = /^[a-zA-Z0-9-]{3,32}$/;

/** Chooses or clears a sandbox agent's saved Chrome profile, stopping the sandbox first if needed. */
export function ProfileDialog({
  agent,
  onChanged,
  onClose,
}: {
  agent: string;
  onChanged?: (warning?: string) => void;
  onClose: () => void;
}) {
  const { value: profiles, problem: profilesProblem } = useAnswer(answers.profiles);
  const { value: current, problem: currentProblem } = useAnswer(answers.profileOf(agent));
  const [chosen, setChosen] = useState<string>();
  const [name, setName] = useState("");
  const [needsStop, setNeedsStop] = useState(false);
  const action = useAction();

  const initial = current?.profile ?? NONE;
  const selected = chosen ?? initial;
  const trimmed = name.trim();
  const isDisabled = profilesProblem?.text === PROFILES_DISABLED;
  const loadProblem = isDisabled ? undefined : (profilesProblem ?? currentProblem);

  const apply = async (stopFirst: boolean) => {
    let warning: string | undefined;
    if (stopFirst) {
      const stopped = await api.stopSandbox(agent);
      warning = stopped.warning;
    }
    let target: string | null;
    if (selected === NEW) {
      const created = await api.createProfile(trimmed);
      target = created.name;
    } else if (selected === NONE) {
      target = null;
    } else {
      target = selected;
    }
    await api.setAgentProfile(agent, target);
    onChanged?.(warning);
  };

  const submit = (stopFirst: boolean) => {
    setNeedsStop(false);
    void action
      .run(async () => {
        try {
          await apply(stopFirst);
        } catch (error) {
          if (
            !stopFirst &&
            error instanceof Error &&
            error.message.includes("Stop the sandbox before switching")
          ) {
            setNeedsStop(true);
            throw new Error(
              "The sandbox is running. Stop it first to switch Chrome profiles (saves workspace and current profile).",
              { cause: error },
            );
          }
          throw error;
        }
      })
      .then((done) => done && onClose());
  };

  const canSave =
    !action.pending &&
    profiles !== undefined &&
    current !== undefined &&
    selected !== initial &&
    (selected !== NEW || PROFILE_NAME.test(trimmed));

  return (
    <dialog
      ref={(element) => {
        if (element?.open === false) {
          element.showModal();
        }
      }}
      className="share"
      aria-label="Chrome profile"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit(false);
        }}
      >
        <h2>Chrome profile</h2>
        {isDisabled ? (
          <p className="quiet">
            Chrome profiles are turned off on this deployment. Set <code>PROFILE_KEY</code> to 32
            random hex bytes to enable them.
          </p>
        ) : (
          <>
            <Notice problem={loadProblem} />
            {(profiles === undefined || current === undefined) && loadProblem === undefined && (
              <Loading />
            )}
            {profiles !== undefined && current !== undefined && (
              <Choices
                name="Chrome profile"
                value={selected}
                onChange={(next) => {
                  setChosen(next);
                  setNeedsStop(false);
                }}
                disabled={action.pending}
                options={[
                  { value: NONE, label: "No Chrome profile" },
                  ...profiles.map((profile: ProfileRow) => ({
                    value: profile.name,
                    label: profile.name,
                  })),
                  { value: NEW, label: "New profile" },
                ]}
              />
            )}
            {selected === NEW && (
              <Input
                aria-label="New profile name"
                placeholder="claude"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoFocus
              />
            )}
            <p className="quiet">
              Restores saved Chrome sign-ins when this sandbox starts. Anything in the sandbox can
              use them; concurrent sandboxes on the same profile overwrite each other on save.
            </p>
            <Notice problem={action.problem} />
          </>
        )}
        <div className="share-acts">
          {!isDisabled &&
            (needsStop ? (
              <Button
                type="button"
                disabled={action.pending || !canSave}
                onClick={() => submit(true)}
              >
                Stop sandbox &amp; switch
              </Button>
            ) : (
              <Button type="submit" disabled={!canSave}>
                Save
              </Button>
            ))}
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
