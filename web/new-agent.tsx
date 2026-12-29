import type { ComposerActions } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon } from "@earendil-works/elanor-icons-react/auto-awesome";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import type { Models, ProfileRow, ProjectRow } from "./api.ts";
import { PeekingCloud } from "./cloud.tsx";
import type { Message, MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { draftRevision, uploadedIn } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { back, go, problemOf, toList, useNarrow } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { BackIcon } from "./icons.tsx";
import { storedPlaces, storePlaces } from "./kept.ts";
import { liveCall } from "./live-call.ts";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { lastChoice, rememberChoice } from "./last-choice.ts";
import { ModelPicker } from "./model-picker.tsx";
import { hold, letGo, sendHeld, wasTakenBack } from "./outbox.ts";
import type { Choice } from "./model-picker.tsx";
import { ProfilePicker } from "./profile-picker.tsx";
import { NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";
import { PictureViewer } from "./pictures.tsx";
import { sendInOrder } from "./sending.ts";
import { beginStart } from "./starting.ts";
import { afterSwipe } from "./swipe-back.ts";
import { namesIn } from "./unsent.ts";
import { withArrived } from "./uploads.ts";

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
  checkedStarts,
  project: asked,
  onStarted,
}: {
  models: Models | undefined;
  /** Newest first. */
  agents: ReadonlyArray<AgentRow>;
  checkedStarts: boolean;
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
  const [profiles, setProfiles] = useState<Array<ProfileRow>>();
  const [profile, setProfile] = useState<string>();
  const [picks, setPicks] = useState<Place>();
  const [problem, setProblem] = useState<Problem>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    void api.profiles().then(
      (listed) => {
        if (active) {
          setProfiles(listed);
        }
      },
      () => {
        if (active) {
          setProfiles(undefined);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  useEffect(() => {
    let active = true;
    void Promise.allSettled([api.repositories(), api.projects()]).then(([repos, projs]) => {
      if (!active) {
        return;
      }
      const found = repos.status === "fulfilled" ? repos.value.map((one) => one.repo) : undefined;
      const listed = projs.status === "fulfilled" ? projs.value : undefined;
      if (found !== undefined) {
        setRepositories(found);
      }
      if (listed !== undefined) {
        setProjects(listed);
      }
      if (found !== undefined && listed !== undefined) {
        storePlaces({ projects: listed, repositories: found });
        setProblem(undefined);
      } else {
        const failure =
          projs.status === "rejected"
            ? problemOf(projs.reason)
            : repos.status === "rejected"
              ? problemOf(repos.reason)
              : undefined;
        if (failure !== undefined) {
          const missingList = listed === undefined ? "projects" : "repositories";
          setProblem({
            ...failure,
            text: failure.text.includes(missingList)
              ? failure.text
              : `Couldn't load ${missingList}. ${failure.text}`,
          });
        }
      }
    });
    return () => {
      active = false;
    };
  }, [attempt]);
  // A call that began in the list goes on here, where the keyboard would hide half the page.
  const [isCalling] = useState(() => liveCall.view() !== undefined);
  const inCall = useSyncExternalStore(liveCall.subscribe, () => liveCall.view() !== undefined);
  const leaves = useNarrow() && !inCall;
  const actions = useRef<ComposerActions<MessageChip>>(null);
  const places = useMemo(
    () =>
      (projects === undefined || repositories === undefined) && problem === undefined
        ? undefined
        : byUse(placesOf(projects ?? [], repositories ?? []), agents),
    [projects, repositories, agents, problem],
  );
  // The device knows the place picked last only by its mark, so its name waits for the lists.
  const [hasLast] = useState(() => namesIn(localStorage).some((name) => LAST_PLACE.test(name)));
  const named = asked === undefined ? undefined : askedPlace(asked, places);
  const last =
    asked === undefined ? places?.find((one) => one.kind !== "none" && wasLast(one)) : undefined;
  const place = picks ?? named ?? last ?? NOWHERE;
  const isFinding =
    picks === undefined &&
    named === undefined &&
    last === undefined &&
    (asked !== undefined || (hasLast && (places === undefined || problem !== undefined)));
  const missing = isFinding && places !== undefined;
  const choice = picked ?? (models === undefined ? undefined : lastChoice(models));
  const pickPlace = (next: Place) => {
    setPicks(next);
    rememberPlace(next);
  };
  const pickChoice = (all: Models, next: Choice) => {
    setPicked(next);
    rememberChoice(all, next);
  };
  const screen = useRef<HTMLElement>(null);
  const { report } = useHeld();
  const [busy, setSending] = useState(false);
  const received = useMemo(
    () =>
      new Set(
        agents.flatMap(({ requestId }) =>
          requestId?.startsWith("new:") ? [requestId.split(":")[1] ?? ""] : [],
        ),
      ),
    [agents],
  );
  const show = (id: string, from: string) =>
    afterSwipe(() => {
      if (screen.current !== null && location.href === from) {
        liveCall.follow(id);
        go(`/a/${id}`, true);
      }
    });
  const starting = useRef<Promise<string>>(undefined);
  const start = async (
    { text, files, brings, key, ready, written }: Sent,
    sendsDraft: boolean,
    started?: (id: string) => void,
  ) => {
    if (missing) {
      throw new Error("Choose a project or No project before starting.");
    }
    if (choice === undefined || isFinding) {
      throw new Error(
        `The ${choice === undefined ? "models" : "projects"} are still loading. Try again in a moment.`,
      );
    }
    const settings = {
      task: text,
      sendsDraft,
      ...choice,
      ...(place.kind === "project" && { project: place.id }),
      ...(place.kind === "repository" && { repo: place.repo }),
      ...(profile !== undefined && { profile }),
    };
    const row = {
      task: text,
      model: choice.model,
      ...(place.kind === "project" && { project: { id: place.id, name: place.name } }),
      ...(place.kind === "repository" && { repo: place.repo }),
    };
    const shown = beginStart(row, key);
    const isLeft = sendsDraft && leaves;
    if (isLeft) {
      toList();
    }
    const request = async () => {
      const bodyWith = async (ids: Array<string>) => {
        const input = { ...settings, files: ids };
        if (!sendsDraft) {
          return { ...input, requestId: key };
        }
        const bytes = new TextEncoder().encode(JSON.stringify(input));
        const signature = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        ).join(".");
        return {
          ...input,
          requestId: `new:${key}:${signature}`,
          draftRevision: draftRevision("new"),
        };
      };
      const holdNow = async (message: Message) => {
        const body = await bodyWith(uploadedIn(message));
        hold({ kind: "start", key, written: message, body, row });
      };
      const kept = isLeft ? written : undefined;
      if (kept !== undefined) {
        await holdNow(kept);
      }
      const ids = (await files?.()) ?? [];
      await ready;
      const body = await bodyWith(ids);
      shown.asked(body.requestId);
      const ask = () => api.start(body);
      if (kept !== undefined) {
        await holdNow(withArrived(kept));
      }
      const started = await (kept === undefined ? ask() : sendHeld(key, ask, shown.waits));
      if (started === undefined) {
        throw new Error("Another tab sent it.");
      }
      return started.id;
    };
    starting.current = request();
    try {
      const id = await starting.current;
      shown.confirm(id);
      started?.(id);
      void sendInOrder(id, { key: taskMessageId(id), text, brings }, () => Promise.resolve());
      void onStarted();
      return id;
    } catch (error) {
      letGo(key);
      starting.current = undefined;
      const listed = shown.agent();
      if (listed !== undefined) {
        return listed;
      }
      shown.fail();
      throw error;
    }
  };
  return (
    <section ref={screen} className="chat" aria-label="New agent">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="Back"
          onClick={() => back("/")}
        >
          <BackIcon />
        </button>
        <h1 className="shown" aria-live="polite">
          {busy ? "Starting agent…" : "New agent"}
        </h1>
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
        <Notice problem={problem} retry={() => retry(attempt + 1)} />
        {missing && <p>Choose a project or No project before starting.</p>}
        <div className="setup-room">
          <PeekingCloud isOff={busy} />
          <div
            inert={busy}
            className="setup"
            role="group"
            aria-label="Where it works, and with what"
          >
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
            {profiles !== undefined && profiles.length > 0 && (
              <ProfilePicker
                className="setup-line profile-line"
                profiles={profiles}
                value={profile}
                onChange={setProfile}
                onAdded={(created) => {
                  setProfiles([...profiles, created]);
                  setProfile(created.name);
                }}
                onNamed={() => actions.current?.focus()}
              />
            )}
          </div>
        </div>
      </div>
      <MessageBox
        draft="new"
        received={checkedStarts ? received : undefined}
        model={choice?.model}
        placeholder="Describe a task"
        focused={!isCalling}
        sendsAtOnce={leaves}
        actionsRef={actions}
        send={async (message) => {
          const from = location.href;
          setSending(!leaves);
          try {
            const id = await start(message, true);
            if (!leaves) {
              show(id, from);
            }
          } catch (error) {
            if (!wasTakenBack(error) && (screen.current === null || location.href !== from)) {
              const { text, signedOut } = problemOf(error);
              report({
                text: `The new agent didn’t start: ${text} What you wrote is back in New agent.`,
                signedOut,
              });
            }
            throw error;
          } finally {
            setSending(false);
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
          const from = location.href;
          const id = await start({ text, key }, false, (started) => hear(taskMessageId(started)));
          show(id, from);
        }}
      />
      <PictureViewer />
    </section>
  );
}
