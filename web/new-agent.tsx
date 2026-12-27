import type { ComposerActions } from "@earendil-works/elanor-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import type { Models, ProjectRow } from "./api.ts";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { namesIn } from "./draft.ts";
import { back, go } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { storedPlaces, storePlaces } from "./kept.ts";
import { MessageBox } from "./message-box.tsx";
import { fittingLevel, fittingSpeed, ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";

const LAST = "last-choice";
/** Where the device keeps which project or repository was picked last, without its name; the second from before projects had names. */
const LAST_PLACE = /^last-(?:project|repository)\//;
const lastMark = (key: string) => `last-project/${markOf(key)}`;

/** Whether `place` was picked last: itself, or as a repository before it became this project. */
function wasLast(place: Place): boolean {
  const repo = place.kind === "none" ? undefined : place.repo;
  return (
    localStorage.getItem(lastMark(placeKey(place))) !== null ||
    (repo !== undefined &&
      (localStorage.getItem(lastMark(repo)) ??
        localStorage.getItem(`last-repository/${markOf(repo)}`)) !== null)
  );
}

function rememberPlace(place: Place): void {
  for (const name of namesIn(localStorage)) {
    if (LAST_PLACE.test(name)) {
      localStorage.removeItem(name);
    }
  }
  if (place.kind !== "none") {
    localStorage.setItem(lastMark(placeKey(place)), "");
  }
}

/** What was picked here last, while it is still offered. */
function lastChoice({ default: usual, models }: Models): Choice {
  const [model, thinking, speed] = (localStorage.getItem(LAST) ?? "").split(" ");
  const known =
    models.find((one) => one.id === model) ?? models.find((one) => one.id === usual.model);
  return {
    model: known?.id ?? usual.model,
    speed: fittingSpeed(known, speed),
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

/** The place `asked` names: a project's id, or `none`. Undefined while the places load, or when it names none of them. */
function askedPlace(asked: string, places: ReadonlyArray<Place> | undefined): Place | undefined {
  return asked === "none"
    ? NOWHERE
    : places?.find((one) => one.kind === "project" && one.id === asked);
}

export function NewAgent({
  models,
  project: asked,
  onStarted,
}: {
  models: Models | undefined;
  /** Where the address asks it to start, instead of where one was started last: a project's id, or `none`. */
  project?: string | undefined;
  onStarted: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<Choice>();
  const [cached] = useState(storedPlaces);
  const [repositories, setRepositories] = useState<Array<string> | undefined>(
    () => cached?.repositories,
  );
  const [projects, setProjects] = useState<Array<ProjectRow> | undefined>(() => cached?.projects);
  const [picks, setPicks] = useState<Place>();
  useEffect(() => {
    let active = true;
    void Promise.all([
      api.repositories().then(
        (found) => found.map((one) => one.repo),
        () => [] as Array<string>,
      ),
      api.projects().catch(() => [] as Array<ProjectRow>),
    ]).then(([repos, projs]) => {
      if (!active) {
        return;
      }
      setRepositories(repos);
      setProjects(projs);
      storePlaces({ projects: projs, repositories: repos });
    });
    return () => {
      active = false;
    };
  }, []);
  const actions = useRef<ComposerActions<MessageChip>>(null);
  const places = useMemo(
    () =>
      projects === undefined || repositories === undefined
        ? undefined
        : placesOf(projects, repositories),
    [projects, repositories],
  );
  // The device knows the place picked last only by its mark, so its name waits for the lists.
  const [hasLast] = useState(() => namesIn(localStorage).some((name) => LAST_PLACE.test(name)));
  const named = asked === undefined ? undefined : askedPlace(asked, places);
  const isFinding =
    picks === undefined &&
    named === undefined &&
    places === undefined &&
    (hasLast || asked !== undefined);
  const place =
    picks ?? named ?? places?.find((one) => one.kind !== "none" && wasLast(one)) ?? NOWHERE;
  const repo = place.kind === "none" ? null : (place.repo ?? null);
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
        model={choice?.model}
        placeholder="Describe a task"
        focused
        actionsRef={actions}
        send={async ({ text, files, key }) => {
          if (choice === undefined || isFinding) {
            throw new Error(
              `The ${choice === undefined ? "models" : "projects"} are still loading. Try again in a moment.`,
            );
          }
          const { id } = await api.start({
            task: text,
            files,
            requestId: key,
            sendsDraft: true,
            ...choice,
            ...(place.kind === "project" && { project: place.id }),
            ...(place.kind === "repository" && { repo: place.repo }),
          });
          await onStarted();
          go(`/a/${id}`, true);
        }}
        footer={
          <>
            <ProjectPicker
              places={places}
              value={place}
              isFinding={isFinding}
              onChange={(next) => {
                setPicks(next);
                rememberPlace(next);
              }}
              onAdded={(project) => {
                const next: Place = { kind: "project", id: project.id, name: project.name };
                setProjects([...(projects ?? []), project]);
                setPicks(next);
                rememberPlace(next);
              }}
            />
            {choice !== undefined && models !== undefined && (
              <ModelPicker
                models={models.models}
                value={choice}
                onChange={(next) => {
                  setPicked(next);
                  const level =
                    next.thinking === "persistent" ? lastChoice(models).thinking : next.thinking;
                  localStorage.setItem(LAST, `${next.model} ${level} ${next.speed}`);
                }}
              />
            )}
          </>
        }
      />
    </section>
  );
}
