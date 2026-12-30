import type { ComposerActions } from "@earendil-works/elanor-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import type { Models, ProfileRow, ProjectRow } from "./api.ts";
import { PeekingCloud } from "./cloud.tsx";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { draftRevision, uploadedIn } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { back, go, MODELS_PATH, problemOf, toList, useNarrow, useRead } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { placePath } from "./places.ts";
import { Notice } from "./notice.tsx";
import { BackIcon, ModelsIcon } from "./icons.tsx";
import { storedPlaces, storePlaces } from "./kept.ts";
import { liveCall } from "./live-call.ts";
import { loadChat } from "./chat-screen.tsx";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { lastChoice, rememberChoice } from "./last-choice.ts";
import { ModelPicker } from "./model-picker.tsx";
import { sendSaying } from "./just-sent.ts";
import { hold, sendHeld, wasTakenBack } from "./outbox.ts";
import type { Choice } from "./model-picker.tsx";
import type { RunnerRecord } from "../src/runner-protocol.ts";
import { RunnerFolderPicker, SandboxPicker } from "./sandbox-picker.tsx";
import { activeRunners, isRunnerChoice, runnerIdOf, sandboxChoice } from "./sandbox-choice.ts";
import type { MachineChoice } from "./sandbox-choice.ts";
import { ProfilePicker } from "./profile-picker.tsx";
import { ANYWHERE, NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";
import { startAgent } from "./start-agent.ts";
import { PictureViewer } from "./pictures.tsx";
import { beginStart } from "./starting.ts";
import { afterSwipe } from "./swipe-back.ts";
import { namesIn } from "./unsent.ts";
import { withArrived } from "./uploads.ts";

/** Where the device keeps which project or repository was picked last, without its name; the second from before projects had names. */
const LAST_PLACE = /^last-(?:project|repository)\//;
const lastMark = (key: string) => `last-project/${markOf(key)}`;

/** Whether `place` was picked last: itself, or as a repository before it became this project. */
function wasLast(place: Place): boolean {
  const repo = place.kind === "none" || place.kind === "any" ? undefined : place.repo;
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
  localStorage.setItem(lastMark(placeKey(place)), "");
}

/** `places` with the projects of the newest agents first. */
function byUse(places: ReadonlyArray<Place>, agents: ReadonlyArray<AgentRow>): Array<Place> {
  const order = [...new Set(agents.flatMap(({ project }) => project?.id ?? []))];
  const rank = (place: Place) => {
    const at = order.indexOf(placeKey(place));
    return place.kind === "any" ? -2 : place.kind === "none" ? -1 : at === -1 ? order.length : at;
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
  const [runners, setRunners] = useState<Array<RunnerRecord>>();
  const sandbox = useRead(api.sandboxProvider);
  const [machine, setMachine] = useState<MachineChoice>();
  const [cwd, setCwd] = useState("");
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
    void api.runners().then(
      (listed) => {
        if (active) {
          setRunners(activeRunners(listed));
        }
      },
      () => {
        if (active) {
          setRunners(undefined);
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
  const last = asked === undefined ? (places ?? [ANYWHERE, NOWHERE]).find(wasLast) : undefined;
  const place = picks ?? named ?? last ?? (asked === undefined && !hasLast ? ANYWHERE : NOWHERE);
  const isFinding =
    picks === undefined &&
    named === undefined &&
    last === undefined &&
    (asked !== undefined || (hasLast && (places === undefined || problem !== undefined)));
  const missing = isFinding && places !== undefined;
  const choice = picked ?? (models === undefined ? undefined : lastChoice(models));
  const hasRepo =
    place.kind === "repository" || (place.kind === "project" && place.repo !== undefined);
  const runnerTarget = isRunnerChoice(machine) ? machine : undefined;
  const pickedRunner =
    runnerTarget === undefined
      ? undefined
      : runners?.find((runner) => runner.id === runnerIdOf(runnerTarget));
  const hasRunners = (runners?.length ?? 0) > 0;
  const selection = sandboxChoice(
    sandbox.value,
    machine,
    runnerTarget === undefined ? profile : undefined,
    choice?.model,
    hasRepo,
  );
  const pickPlace = (next: Place) => {
    setPicks(next);
    if (next.kind === "any") {
      setMachine(undefined);
      setCwd("");
      setProfile(undefined);
    }
    rememberPlace(next);
  };
  const pickMachine = (next: MachineChoice | undefined) => {
    setMachine(next);
    if (next !== undefined && place.kind === "any") {
      setPicks(NOWHERE);
    }
    if (isRunnerChoice(next)) {
      setProfile(undefined);
      if (hasRepo) {
        setPicks(NOWHERE);
      }
    } else {
      setCwd("");
    }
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
  const show = (id: string, from: string, follow: ReturnType<typeof liveCall.handoff>) =>
    afterSwipe(() => {
      if (screen.current !== null && location.href === from && follow(id)) {
        go(`/a/${id}`, true);
      }
    });
  /** Sends each thing in the message where it belongs; gives the one agent it went to, if it is one. */
  const sayIt = async ({ text, files, key, ready, written }: Sent): Promise<string | undefined> => {
    if (choice === undefined) {
      throw new Error("The models are still loading. Try again in a moment.");
    }
    const row = { task: text, model: choice.model };
    const shown = beginStart(row);
    if (leaves) {
      toList();
    }
    const bodyWith = (ids: Array<string>) => ({
      key,
      text,
      files: ids,
      ...choice,
      sendsDraft: true,
      draftRevision: draftRevision("new"),
    });
    const kept = leaves ? written : undefined;
    const parts = await sendSaying(
      key,
      shown,
      async () => {
        const held =
          kept === undefined
            ? undefined
            : hold({ kind: "say", key, written: kept, body: bodyWith(uploadedIn(kept)), row });
        const body = bodyWith((await files?.()) ?? []);
        await ready;
        if (kept === undefined) {
          return api.say(body);
        }
        held?.throwIfAborted();
        hold({ kind: "say", key, written: withArrived(kept), body, row });
        return sendHeld(
          key,
          (signal) => api.say(body, signal),
          (why) => shown.waits(why, key),
        );
      },
      onStarted,
    );
    const [only, ...others] = parts ?? [];
    return others.length === 0 ? only?.agent?.id : undefined;
  };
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
    if (selection.conflict !== undefined) {
      throw new Error(selection.conflict);
    }
    const provider = machine === "cloudflare" || machine === "e2b" ? machine : undefined;
    const trimmedCwd = runnerTarget !== undefined ? cwd.trim() : "";
    const settings = {
      ...(provider !== undefined && { sandboxProvider: provider }),
      ...(runnerTarget !== undefined && { target: runnerTarget }),
      ...(trimmedCwd !== "" && { cwd: trimmedCwd }),
      task: text,
      sendsDraft,
      ...choice,
      ...(place.kind === "project" && { project: place.id }),
      ...(place.kind === "repository" && { repo: place.repo }),
      ...(runnerTarget === undefined && profile !== undefined && { profile }),
    };
    const row = {
      task: text,
      model: choice.model,
      ...(runnerTarget !== undefined && { target: runnerTarget }),
      ...(place.kind === "project" && { project: { id: place.id, name: place.name } }),
      ...(place.kind === "repository" && { repo: place.repo }),
    };
    const shown = beginStart(row);
    const isLeft = sendsDraft && leaves;
    if (isLeft) {
      toList();
    }
    const kept = isLeft ? written : undefined;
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
    let held: AbortSignal | undefined;
    const asked = async () => {
      if (kept !== undefined) {
        const body = await bodyWith(uploadedIn(kept));
        held = hold({ kind: "start", key, written: kept, body, row });
      }
      const ids = (await files?.()) ?? [];
      await ready;
      return bodyWith(ids);
    };
    starting.current = startAgent(shown, asked, {
      brings,
      ...(kept !== undefined && {
        held: {
          key,
          now: () => {
            held?.throwIfAborted();
            return { row, written: withArrived(kept) };
          },
        },
      }),
    });
    try {
      const id = await starting.current;
      started?.(id);
      void onStarted();
      return id;
    } catch (error) {
      starting.current = undefined;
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
          onClick={() => back(placePath())}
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
            <button type="button" className="link" onClick={() => go(MODELS_PATH)}>
              Sign in to one under Models.
            </button>
          </p>
        )}
        <Notice problem={problem} retry={() => retry(attempt + 1)} />
        {selection.conflict !== undefined && <p role="alert">{selection.conflict}</p>}
        {selection.conflict === undefined && pickedRunner?.online === false && (
          <p className="quiet">{pickedRunner.name || pickedRunner.id} is offline right now.</p>
        )}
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
                <ModelsIcon />
                <span className="quiet">…</span>
              </span>
            ) : (
              <ModelPicker
                inCard
                models={models.models}
                agents={agents}
                value={choice}
                onChange={(next) => pickChoice(models, next)}
              />
            )}
            {(place.kind !== "any" || hasRunners) && (
              <SandboxPicker
                settings={sandbox}
                runners={runners}
                selection={selection}
                value={machine}
                onChange={pickMachine}
              />
            )}
            {place.kind !== "any" && runnerTarget !== undefined && (
              <RunnerFolderPicker
                className="setup-line cwd-line"
                runner={pickedRunner}
                value={cwd}
                onChange={setCwd}
              />
            )}
            {place.kind !== "any" &&
              runnerTarget === undefined &&
              profiles !== undefined &&
              profiles.length > 0 && (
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
        focused
        sendsAtOnce={leaves}
        actionsRef={actions}
        send={async (message) => {
          const from = location.href;
          const follow = liveCall.handoff();
          setSending(!leaves);
          try {
            if (inCall) {
              await loadChat();
            }
            const id = await (place.kind === "any" ? sayIt(message) : start(message, true));
            if (!leaves && id !== undefined) {
              show(id, from, follow);
            }
          } catch (error) {
            if (!wasTakenBack(error) && (screen.current === null || location.href !== from)) {
              const failure = problemOf(error);
              report({
                ...failure,
                text: failure.isConnection
                  ? `${failure.text} Couldn’t confirm whether your task arrived.`
                  : `${place.kind === "any" ? "That wasn’t sent" : "The new agent didn’t start"}: ${failure.text} What you wrote is back in New agent.`,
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
          const follow = liveCall.handoff();
          const id = await start({ text, key }, false, (started) => hear(taskMessageId(started)));
          show(id, from, follow);
        }}
      />
      <PictureViewer />
    </section>
  );
}
