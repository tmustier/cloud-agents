import type { ComposerActions } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { namesIn } from "./draft.ts";
import { back, go } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { MessageBox } from "./message-box.tsx";
import { fittingLevel, ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";

const LAST = "last-choice";
/** Where the device keeps which repository was picked last, without its name. */
const lastMark = (repo: string) => `last-repository/${markOf(repo)}`;

/** What was picked here last, while it is still offered. */
function lastChoice({ default: usual, models }: Models): Choice {
  const [model, thinking] = (localStorage.getItem(LAST) ?? "").split(" ");
  const known =
    models.find((one) => one.id === model) ?? models.find((one) => one.id === usual.model);
  return {
    model: known?.id ?? usual.model,
    thinking: fittingLevel(known, thinking === undefined ? usual.thinking : thinking),
  };
}

/** Which secrets an agent in `repo` gets. Give it `repo` as its key too, so that it starts over with another one. */
function SecretNames({ repo }: { repo: string | null }) {
  const [names, setNames] = useState<Array<string>>([]);
  useEffect(() => {
    api.secrets(repo).then(
      (found) => setNames(found.map(({ name }) => name)),
      () => setNames([]),
    );
  }, [repo]);
  return names.length > 0 && <p className="quiet">Secrets: {names.join(", ")}</p>;
}

export function NewAgent({
  models,
  onStarted,
}: {
  models: Models | undefined;
  onStarted: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<Choice>();
  const [repositories, setRepositories] = useState<Array<string>>();
  const [picksRepo, setPicksRepo] = useState<string | null>();
  useEffect(() => {
    api.repositories().then(
      (found) => setRepositories(found.map((one) => one.repo)),
      () => setRepositories([]),
    );
  }, []);
  const actions = useRef<ComposerActions<MessageChip>>(null);
  // The device knows the repository picked last only by its mark, so its name waits for the list.
  const [hasLast] = useState(() =>
    namesIn(localStorage).some((name) => name.startsWith("last-repository/")),
  );
  const isFinding = picksRepo === undefined && repositories === undefined && hasLast;
  const repo =
    picksRepo === undefined
      ? (repositories?.find((one) => localStorage.getItem(lastMark(one)) !== null) ?? null)
      : picksRepo;
  const choice = picked ?? (models === undefined ? undefined : lastChoice(models));
  return (
    <section className="chat" aria-label="New agent">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="Back"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1>New agent</h1>
      </header>
      <div className="scroll start">
        <h2>What should it do?</h2>
        <p className="quiet">
          It gets its own Linux machine and keeps working after you close this page.
        </p>
        <SecretNames key={repo} repo={repo} />
        {models?.models.length === 0 && (
          <p>
            You aren’t signed in to a model provider yet.{" "}
            <button type="button" className="link" onClick={() => go("/settings")}>
              Sign in to one in Settings.
            </button>
          </p>
        )}
      </div>
      <MessageBox
        draft="new"
        placeholder="Describe a task"
        focused
        actionsRef={actions}
        send={async ({ text, files, key }) => {
          if (choice === undefined || isFinding) {
            throw new Error(
              `The ${choice === undefined ? "models" : "repositories"} are still loading. Try again in a moment.`,
            );
          }
          const { id } = await api.start({
            task: text,
            files,
            requestId: key,
            sendsDraft: true,
            ...choice,
            ...(repo !== null && { repo }),
          });
          await onStarted();
          go(`/a/${id}`, true);
        }}
        footer={
          <>
            <RepositoryPicker
              repositories={repositories}
              value={repo}
              isFinding={isFinding}
              onChange={(next) => {
                setPicksRepo(next);
                for (const one of repositories ?? []) {
                  localStorage.removeItem(lastMark(one));
                }
                if (next !== null) {
                  localStorage.setItem(lastMark(next), "");
                }
              }}
            />
            {choice !== undefined && models !== undefined && (
              <ModelPicker
                models={models.models}
                value={choice}
                onChange={(next) => {
                  setPicked(next);
                  localStorage.setItem(LAST, `${next.model} ${next.thinking}`);
                }}
              />
            )}
          </>
        }
      />
    </section>
  );
}
