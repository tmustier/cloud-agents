import type { ComposerActions } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon } from "@earendil-works/elanor-icons-react/auto-awesome";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import type { Models, ProjectRow } from "./api.ts";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { namesIn } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { back, go, problemOf } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { storedPlaces, storePlaces } from "./kept.ts";
import { liveCall } from "./live-call.ts";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { lastChoice, rememberChoice } from "./last-choice.ts";
import { ModelPicker } from "./model-picker.tsx";
import type { Choice } from "./model-picker.tsx";
import { NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";
import { afterSwipe } from "./swipe-back.ts";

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

/** `places` with the projects of the newest agents first. */
function byUse(places: ReadonlyArray<Place>, agents: ReadonlyArray<AgentRow>): Array<Place> {
  const order = [...new Set(agents.flatMap(({ project }) => project?.id ?? []))];
  const rank = (place: Place) => {
    const at = order.indexOf(placeKey(place));
    return place.kind === "none" ? -1 : at === -1 ? order.length : at;
  };
  return places.toSorted((a, b) => rank(a) - rank(b));
}

/** The place `asked` names: a project's id, or `none`. Undefined while the places load, or when it names none of them. */
function askedPlace(asked: string, places: ReadonlyArray<Place> | undefined): Place | undefined {
  return asked === "none"
    ? NOWHERE
    : places?.find((one) => one.kind === "project" && one.id === asked);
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
        : byUse(placesOf(projects, repositories), agents),
    [projects, repositories, agents],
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
  const pickChoice = (all: Models, next: Choice) => {
    setPicked(next);
    rememberChoice(all, next);
  };
  const { report } = useHeld();
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  /** Shows the agent `id`, with the voice call if there is one, unless its owner has gone elsewhere meanwhile. */
  const show = (id: string) =>
    afterSwipe(() => {
      if (isOpen.current) {
        liveCall.follow(id);
        go(`/a/${id}`, true);
      }
    });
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
        <h1 className="shown">New agent</h1>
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
        <div className="setup" role="group" aria-label="Where it works, and with what">
          <ProjectPicker
            className="setup-line"
            places={places}
            value={place}
            isFinding={isFinding}
            onNamed={() => actions.current?.focus()}
            onChange={pickPlace}
            onAdded={(project) => {
              setProjects([...(projects ?? []), project]);
              pickPlace({ kind: "project", id: project.id, name: project.name });
            }}
          />
          {choice === undefined || models === undefined ? (
            <span className="setup-line">
              <AutoAwesomeIcon />
              <span className="quiet">…</span>
            </span>
          ) : (
            <ModelPicker
              inCard
              models={models.models}
              value={choice}
              onChange={(next) => pickChoice(models, next)}
            />
          )}
        </div>
      </div>
      <MessageBox
        draft="new"
        model={choice?.model}
        placeholder="Describe a task"
        focused
        actionsRef={actions}
        send={async (message) => {
          try {
            show(await start(message, true));
          } catch (error) {
            if (!isOpen.current) {
              const { text, signedOut } = problemOf(error);
              report({
                text: `The new agent didn’t start: ${text} What you wrote is back in New agent.`,
                signedOut,
              });
            }
            throw error;
          }
        }}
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
          show(
            await start({ text, files: [], key }, false, (started) => hear(taskMessageId(started))),
          );
        }}
      />
    </section>
  );
}
