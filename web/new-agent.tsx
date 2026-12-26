import type { ComposerActions } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import type { MessageChip } from "./draft.ts";
import { back, go } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { MessageBox } from "./message-box.tsx";
import { fittingLevel, ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { RepositoryPicker } from "./repository-picker.tsx";

const LAST = "last-choice";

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

export function NewAgent({
  models,
  onStarted,
}: {
  models: Models | undefined;
  onStarted: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<Choice>();
  const [repositories, setRepositories] = useState<Array<string>>();
  const [repo, setRepo] = useState<string | null>(null);
  useEffect(() => {
    api.repositories().then(
      (found) => setRepositories(found.map((one) => one.repo)),
      () => setRepositories([]),
    );
  }, []);
  const [secrets, setSecrets] = useState<Array<string>>([]);
  useEffect(() => {
    let isLatest = true;
    const show = (names: Array<string>) => {
      if (isLatest) {
        setSecrets(names);
      }
    };
    api.secrets(repo).then(
      (found) => show(found.map(({ name }) => name)),
      () => show([]),
    );
    return () => {
      isLatest = false;
    };
  }, [repo]);
  const actions = useRef<ComposerActions<MessageChip>>(null);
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
        {secrets.length > 0 && <p className="quiet">Secrets: {secrets.join(", ")}</p>}
      </div>
      <MessageBox
        draft="new"
        placeholder="Describe a task"
        focused
        actionsRef={actions}
        send={async ({ text, files, key }) => {
          if (choice === undefined) {
            throw new Error("The models are still loading. Try again in a moment.");
          }
          const { id } = await api.start({
            task: text,
            files,
            requestId: key,
            ...choice,
            ...(repo !== null && { repo }),
          });
          await onStarted();
          go(`/a/${id}`, true);
        }}
        footer={
          <>
            <RepositoryPicker repositories={repositories} value={repo} onChange={setRepo} />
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
