import type { ComposerActions } from "@earendil-works/elanor-react";
import { asSentence, problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { isSandboxProvider } from "../src/sandbox-provider.ts";
import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import { PeekingCloud } from "./cloud.tsx";
import { ConnectModelCard } from "./connect-model-card.tsx";
import type { MessageChip } from "./draft.ts";
import { markOf } from "./device.ts";
import { draftRevision, storedDraft, uploadedIn } from "./draft.ts";
import { useHeld } from "./held.tsx";
import { answers, keepProfile, keepProject } from "./answers.ts";
import { isSettled } from "./question.ts";
import { back, go, toList, useAnswer, useLasting, useNarrow } from "./hooks.ts";

import { placePath } from "./places.ts";
import { Notice } from "./notice.tsx";
import { BackIcon, ModelsIcon } from "./icons.tsx";
import { liveCall } from "./live-call.ts";
import { loadChat } from "./chat-screen.tsx";
import { MessageBox } from "./message-box.tsx";
import type { Sent } from "./message-box.tsx";
import { lastChoice, rememberChoice } from "./last-choice.ts";
import { ModelPicker } from "./model-picker.tsx";
import { sendSaying } from "./just-sent.ts";
import { hold, sendHeld, wasTakenBack } from "./outbox.ts";
import { startWith } from "./start-body.ts";
import { unlessAborted } from "./sending.ts";
import { ownerSignal } from "./owner.ts";
import type { Choice } from "./model-picker.tsx";
import { RunnerFolderPicker, SandboxPicker } from "./sandbox-picker.tsx";
import { useMinute } from "./minute.ts";
import { activeRunners, isRunnerChoice, runnerIdOf, sandboxChoice } from "./sandbox-choice.ts";
import type { MachineChoice } from "./sandbox-choice.ts";
import { ProfilePicker } from "./profile-picker.tsx";
import { ANYWHERE, NOWHERE, placeKey, placesOf, ProjectPicker } from "./project-picker.tsx";
import type { Place } from "./project-picker.tsx";
import { startAgent } from "./start-agent.ts";
import { PictureViewer } from "./pictures.tsx";
import { beginStart } from "./starting.ts";
import { isIPhoneOnItsSide } from "./keyboard.ts";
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
  const order = new Map<string, number>();
  for (const { project } of agents) {
    if (project !== undefined && !order.has(project.id)) {
      order.set(project.id, order.size);
    }
  }
  const rank = (place: Place) => {
    if (place.kind === "any") {
      return -2;
    }
    if (place.kind === "none") {
      return -1;
    }
    return order.get(placeKey(place)) ?? order.size;
  };
  return places.toSorted((a, b) => rank(a) - rank(b));
}

/** The place `asked` names: a project's id, or `none`. Undefined while the places load, or when it names none of them. */
function askedPlace(asked: string, places: ReadonlyArray<Place> | undefined): Place | undefined {
  return asked === "none"
    ? NOWHERE
    : places?.find((one) => one.kind === "project" && one.id === asked);
}

// agent-default (not a user rule): 2026-12-30 — how long the choices for a new agent wait for each other, so that none moves the others.
const PENDING_MS = 1500;

/** Pressed on the way to another app or tab too. */
const MODIFIERS: ReadonlySet<string> = new Set(["Alt", "Control", "Meta", "Shift"]);

/** Why the places to start in are not all here, in words that say which are missing. */
function missingList(
  projects: Problem | undefined,
  repositories: Problem | undefined,
): Problem | undefined {
  const problem = projects ?? repositories;
  const what = projects === undefined ? "repositories" : "projects";
  return problem === undefined || problem.text.includes(what)
    ? problem
    : { ...problem, text: `Couldn't load ${what}. ${problem.text}` };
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
  const listed = useAnswer(answers.projects);
  const found = useAnswer(answers.repositories);
  const { value: projects } = listed;
  const { value: repositories } = found;
  const savedProfiles = useAnswer(answers.profiles);
  const { value: profiles } = savedProfiles;
  const again = () => {
    for (const { refresh } of [listed, found, savedProfiles, pairedRunners]) {
      void refresh();
    }
  };
  const problem = useMemo(
    () => missingList(listed.problem, found.problem),
    [listed.problem, found.problem],
  );
  const pairedRunners = useAnswer(answers.runners);
  const runners = useMemo(
    () => (pairedRunners.value === undefined ? undefined : activeRunners(pairedRunners.value)),
    [pairedRunners.value],
  );
  const sandbox = useAnswer(answers.sandbox);
  const [machine, setMachine] = useState<MachineChoice>();
  const [cwd, setCwd] = useState("");
  const [profile, setProfile] = useState<string>();
  const [picks, setPicks] = useState<Place>();
  const inCall = useSyncExternalStore(liveCall.subscribe, () => liveCall.view() !== undefined);
  const leaves = useNarrow() && !inCall;
  const [opensKeyboard] = useState(() => !isIPhoneOnItsSide());
  const actions = useRef<ComposerActions<MessageChip>>(null);
  const places = useMemo(
    () =>
      projects === undefined && repositories === undefined && problem === undefined
        ? undefined
        : byUse(placesOf(projects ?? [], repositories ?? []), agents),
    [projects, repositories, agents, problem],
  );
  // The device knows the place picked last only by its mark, so its name waits for the lists.
  const [hasLast] = useState(() => namesIn(localStorage).some((name) => LAST_PLACE.test(name)));
  const named = asked === undefined ? undefined : askedPlace(asked, places);
  const last = useMemo(
    () => (asked === undefined ? (places ?? [ANYWHERE, NOWHERE]).find(wasLast) : undefined),
    [asked, places],
  );
  const place = picks ?? named ?? last ?? (asked === undefined && !hasLast ? ANYWHERE : NOWHERE);
  const allPlacesSettled = isSettled(listed) && isSettled(found);
  const isFinding =
    picks === undefined &&
    named === undefined &&
    last === undefined &&
    (asked !== undefined || (hasLast && (!allPlacesSettled || problem !== undefined)));
  const missing = isFinding && (asked !== undefined ? isSettled(listed) : allPlacesSettled);
  const hasNoModels = models !== undefined && models.models.length === 0;
  const choice = picked ?? (models === undefined ? undefined : lastChoice(models));
  const hasRepo =
    place.kind === "repository" || (place.kind === "project" && place.repo !== undefined);
  const runnerTarget = isRunnerChoice(machine) ? machine : undefined;
  const pickedRunner =
    runnerTarget === undefined
      ? undefined
      : runners?.find((runner) => runner.id === runnerIdOf(runnerTarget));
  const hasRunners = (runners?.length ?? 0) > 0;
  const isUnknown = models === undefined || ![listed, pairedRunners, sandbox].every(isSettled);
  const isPending = !useLasting(isUnknown, PENDING_MS) && isUnknown;
  const selection = sandboxChoice(
    sandbox.value,
    machine,
    runnerTarget === undefined ? profile : undefined,
    choice?.model,
    hasRepo,
    useMinute(),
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
  const uses = useRef(0);
  const noteUse = () => {
    uses.current += 1;
  };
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
  const sayIt = async (
    { text, files, key, ready, written }: Sent,
    waited: () => void,
  ): Promise<string | undefined> => {
    if (hasNoModels) {
      throw new Error("Connect a model provider under Models first.");
    }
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
    const kept = written;
    const waits = (why: string | undefined) => {
      shown.waits(why, key);
      if (why !== undefined) {
        waited();
      }
    };
    const parts = await sendSaying(
      key,
      shown,
      async () => {
        const held =
          kept === undefined
            ? undefined
            : hold({ kind: "say", key, written: kept, body: bodyWith(uploadedIn(kept)), row });
        const [uploadedIds] = await Promise.all([
          unlessAborted(async () => files?.(waits), held ?? ownerSignal),
          ready,
        ]);
        const body = bodyWith(uploadedIds ?? []);
        if (kept === undefined) {
          return api.say(body);
        }
        held?.throwIfAborted();
        hold({ kind: "say", key, written: withArrived(kept), body, row });
        return sendHeld(key, (signal) => api.say(body, signal), waits);
      },
      onStarted,
    );
    const [only, ...others] = parts ?? [];
    return others.length === 0 &&
      only !== undefined &&
      (only.state === "created" || only.state === "existing")
      ? only.agent.id
      : undefined;
  };
  const starting = useRef<Promise<string | undefined>>(undefined);
  const start = async (
    { text, files, brings, key, ready, written }: Sent,
    sendsDraft: boolean,
    { started, waited }: { started?: (id: string) => void; waited?: () => void } = {},
  ) => {
    if (hasNoModels) {
      throw new Error("Connect a model provider under Models first.");
    }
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
    const provider = isSandboxProvider(machine) ? machine : undefined;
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
    if (sendsDraft && leaves) {
      toList();
    }
    const kept = sendsDraft ? written : undefined;
    const bodyWith = (ids: Array<string>) =>
      startWith(
        {
          ...settings,
          files: ids,
          requestId: key,
          ...(sendsDraft && { draftRevision: draftRevision("new") }),
        },
        key,
        ids,
      );
    const waits = (why: string | undefined) => {
      shown.waits(why, key);
      if (why !== undefined) {
        waited?.();
      }
    };
    let held: AbortSignal | undefined;
    const asked = async () => {
      if (kept !== undefined) {
        const body = await bodyWith(uploadedIn(kept));
        held = hold({ kind: "start", key, written: kept, body, row });
      }
      const [uploadedIds] = await Promise.all([
        unlessAborted(async () => files?.(waits), held ?? ownerSignal),
        ready,
      ]);
      return bodyWith(uploadedIds ?? []);
    };
    starting.current = startAgent(shown, asked, {
      brings,
      ...(waited !== undefined && { waited }),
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
      if (id === undefined) {
        starting.current = undefined;
      } else {
        started?.(id);
      }
      void onStarted();
      return id;
    } catch (error) {
      starting.current = undefined;
      throw error;
    }
  };
  return (
    <section
      ref={screen}
      className="chat"
      aria-label="New agent"
      onPointerDownCapture={noteUse}
      onDropCapture={noteUse}
      onKeyDownCapture={({ key }) => {
        if (!MODIFIERS.has(key)) {
          noteUse();
        }
      }}
    >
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
        {hasNoModels ? (
          <ConnectModelCard />
        ) : (
          <>
            <Notice problem={problem} retry={again} />
            {selection.conflict !== undefined && <p role="alert">{selection.conflict}</p>}
            {selection.conflict === undefined && pickedRunner?.online === false && (
              <p className="quiet">
                {pickedRunner.name || pickedRunner.id}{" "}
                {pickedRunner.problem === undefined
                  ? "is offline right now."
                  : `is connected but can't run commands: ${pickedRunner.problem}`}
              </p>
            )}
            {missing && <p>Choose a project or No project before starting.</p>}
            <div className="setup-room" data-pending={isPending ? "" : undefined}>
              <PeekingCloud isOff={busy} />
              <div
                inert={busy}
                className="setup"
                role="group"
                aria-label="Project, sandbox and model"
              >
                <ProjectPicker
                  className="setup-line"
                  places={places}
                  value={place}
                  isFinding={isFinding}
                  onNamed={() => actions.current?.focus()}
                  onChange={pickPlace}
                  onAdded={(project) => {
                    keepProject(project);
                    pickPlace({ kind: "project", id: project.id, name: project.name });
                  }}
                />
                {choice === undefined || models === undefined ? (
                  <>
                    <span className="setup-line">
                      <ModelsIcon />
                      <span className="quiet">…</span>
                    </span>
                    <span className="levels-cover" aria-hidden="true" />
                  </>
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
                        keepProfile(created);
                        setProfile(created.name);
                      }}
                      onNamed={() => actions.current?.focus()}
                    />
                  )}
              </div>
            </div>
          </>
        )}
      </div>
      {!hasNoModels && (
        <MessageBox
          draft="new"
          received={checkedStarts ? received : undefined}
          model={choice?.model}
          placeholder="Describe a task"
          focused={opensKeyboard}
          sendsAtOnce
          actionsRef={actions}
          send={async (message) => {
            const from = location.href;
            const follow = liveCall.handoff();
            setSending(!leaves);
            const usesBefore = uses.current;
            let hasWaited = false;
            const waited = () => {
              hasWaited = true;
              setSending(false);
            };
            const isForNext = () =>
              hasWaited && (uses.current !== usesBefore || storedDraft("new").length > 0);
            try {
              const [, id] = await Promise.all([
                inCall ? loadChat() : Promise.resolve(),
                place.kind === "any" ? sayIt(message, waited) : start(message, true, { waited }),
              ]);
              if (!leaves && id !== undefined && !isForNext()) {
                show(id, from, follow);
              }
            } catch (error) {
              if (!wasTakenBack(error) && (screen.current === null || location.href !== from)) {
                const failure = problemOf(error);
                report({
                  ...failure,
                  text: `Your task wasn’t sent: ${asSentence(failure.text)} It’s back in New agent.`,
                  opens: "/new",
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
              if (id === undefined) {
                return;
              }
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
            const id = await start({ text, key }, false, {
              started: (made) => hear(taskMessageId(made)),
            });
            if (id !== undefined) {
              show(id, from, follow);
            }
          }}
        />
      )}
      <PictureViewer />
    </section>
  );
}
