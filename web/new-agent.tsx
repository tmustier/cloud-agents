import type { ComposerActions } from "@earendil-works/elanor-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import type { Models, ProjectRow } from "./api.ts";
import type { ModelOption } from "../src/protocol.ts";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { namesIn } from "./draft.ts";
import { back, go } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { storedPlaces, storePlaces } from "./kept.ts";
import { liveCall } from "./live-call.ts";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { fittingLevel, fittingSpeed, ModelPicker, providersOf } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { nameOf, NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";

const LAST = "last-choice";
/** The same for one provider, for coming back to it. */
const lastOf = (provider: string) => `${LAST}/${provider}`;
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

/** What `words` name among `models`, or what is nearest to it, and `usual` when they name none. */
function choiceIn(models: ReadonlyArray<ModelOption>, words: string | null, usual: Choice): Choice {
  const [model, thinking, speed] = (words ?? "").split(" ");
  const known =
    models.find((one) => one.id === model) ??
    models.find((one) => one.id === usual.model) ??
    models[0];
  return {
    model: known?.id ?? usual.model,
    speed: fittingSpeed(known, speed),
    thinking: fittingLevel(known, thinking === undefined ? usual.thinking : thinking),
  };
}

/** What was picked here last, while it is still offered. */
const lastChoice = ({ default: usual, models }: Models): Choice =>
  choiceIn(models, localStorage.getItem(LAST), { speed: "standard", ...usual });

function rememberChoice(next: Choice, thinking: string, provider: string | undefined): void {
  const words = `${next.model} ${thinking} ${next.speed}`;
  localStorage.setItem(LAST, words);
  if (provider !== undefined) {
    localStorage.setItem(lastOf(provider), words);
  }
}

// agent-default (not a user rule): 2026-12-28 — how many projects are one press away; the rest are behind "Other…".
const NEAR = 5;

/** The projects to offer first: those with the newest agents, and `picked` wherever it ranks. */
function nearPlaces(
  places: ReadonlyArray<Place>,
  picked: Place,
  agents: ReadonlyArray<AgentRow>,
): Array<Place> {
  const order = [...new Set(agents.flatMap(({ project }) => project?.id ?? []))];
  const rank = (place: Place) => {
    const at = order.indexOf(placeKey(place));
    return at === -1 ? order.length : at;
  };
  const near = places
    .filter(({ kind }) => kind === "project")
    .toSorted((a, b) => rank(a) - rank(b))
    .slice(0, NEAR);
  const isNear = [NOWHERE, ...near].some((one) => placeKey(one) === placeKey(picked));
  return isNear ? near : [picked, ...near.slice(0, NEAR - 1)];
}

/** One of a few answers to press. */
function Chip({
  isPicked,
  onPick,
  children,
}: {
  isPicked: boolean;
  onPick: () => void;
  children: string;
}) {
  return (
    <button type="button" className="step" aria-pressed={isPicked} onClick={onPick}>
      <span className="gist">{children}</span>
    </button>
  );
}

/** The place `asked` names: a project's id, or `none`. Undefined while the places load, or when it names none of them. */
function askedPlace(asked: string, places: ReadonlyArray<Place> | undefined): Place | undefined {
  return asked === "none"
    ? NOWHERE
    : places?.find((one) => one.kind === "project" && one.id === asked);
}

/** Shows the agent `id`, with the voice call if there is one. */
function show(id: string): void {
  liveCall.follow(id);
  go(`/a/${id}`, true);
}

export function NewAgent({
  models,
  agents,
  project: asked,
  onStarted,
}: {
  models: Models | undefined;
  /** Newest first. */
  agents: ReadonlyArray<AgentRow>;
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
  const choice = picked ?? (models === undefined ? undefined : lastChoice(models));
  const pickPlace = (next: Place) => {
    setPicks(next);
    rememberPlace(next);
  };
  const providers = useMemo(() => providersOf(models?.models ?? []), [models]);
  const providerOf = (model: string) => models?.models.find((one) => one.id === model)?.provider;
  const pickChoice = (all: Models, next: Choice) => {
    setPicked(next);
    const level = next.thinking === "persistent" ? lastChoice(all).thinking : next.thinking;
    rememberChoice(next, level, providerOf(next.model));
  };
  const starting = useRef<Promise<string>>(undefined);
  const start = async (
    { text, files, key }: Sent,
    sendsDraft: boolean,
    started?: (id: string) => void,
  ) => {
    if (choice === undefined || isFinding) {
      throw new Error(
        `The ${choice === undefined ? "models" : "projects"} are still loading. Try again in a moment.`,
      );
    }
    const request = api.start({
      task: text,
      files,
      requestId: key,
      sendsDraft,
      ...choice,
      ...(place.kind === "project" && { project: place.id }),
      ...(place.kind === "repository" && { repo: place.repo }),
    });
    starting.current = request.then(({ id }) => id);
    try {
      const id = await starting.current;
      started?.(id);
      await onStarted();
      return id;
    } catch (error) {
      starting.current = undefined;
      throw error;
    }
  };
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
        {models?.models.length === 0 && (
          <p>
            You aren’t signed in to a model provider yet.{" "}
            <button type="button" className="link" onClick={() => go("/settings")}>
              Sign in to one in Settings.
            </button>
          </p>
        )}
        <fieldset>
          <legend>Project</legend>
          {places !== undefined &&
            nearPlaces(places, place, agents).map((one) => (
              <Chip
                key={placeKey(one)}
                isPicked={placeKey(one) === placeKey(place)}
                onPick={() => pickPlace(one)}
              >
                {nameOf(one)}
              </Chip>
            ))}
          <Chip isPicked={!isFinding && place.kind === "none"} onPick={() => pickPlace(NOWHERE)}>
            {nameOf(NOWHERE)}
          </Chip>
          <ProjectPicker
            label="Other…"
            places={places}
            value={place}
            onChange={pickPlace}
            onAdded={(project) => {
              setProjects([...(projects ?? []), project]);
              pickPlace({ kind: "project", id: project.id, name: project.name });
            }}
          />
        </fieldset>
        {choice !== undefined && models !== undefined && (
          <fieldset>
            <legend>Model</legend>
            {providers.length > 1 &&
              providers.map(({ provider, label }) => (
                <Chip
                  key={provider}
                  isPicked={providerOf(choice.model) === provider}
                  onPick={() => {
                    if (providerOf(choice.model) !== provider) {
                      const own = models.models.filter((one) => one.provider === provider);
                      const kept = localStorage.getItem(lastOf(provider));
                      pickChoice(models, choiceIn(own, kept, choice));
                    }
                  }}
                >
                  {label}
                </Chip>
              ))}
            <div className="exactly">
              <ModelPicker
                models={models.models}
                value={choice}
                onChange={(next) => pickChoice(models, next)}
              />
            </div>
          </fieldset>
        )}
      </div>
      <MessageBox
        draft="new"
        model={choice?.model}
        placeholder="Describe a task"
        focused
        actionsRef={actions}
        send={async (message) => show(await start(message, true))}
        onTask={async (text, hear) => {
          const key = crypto.randomUUID();
          if (starting.current !== undefined) {
            const id = await starting.current;
            const forget = hear(key);
            try {
              await api.send(id, { text, files: [], steer: true, id: key });
            } catch (error) {
              forget();
              throw error;
            }
            return;
          }
          const from = location.href;
          const id = await start({ text, files: [], key }, false, (started) =>
            hear(taskMessageId(started)),
          );
          if (location.href === from) {
            show(id);
          }
        }}
      />
    </section>
  );
}
