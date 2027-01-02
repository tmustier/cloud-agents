import "./page.css";
import "./places.css";
import "./list-motion.css";
import "@earendil-works/elanor-fonts/niphra-mono.css";
import "@earendil-works/design-tokens/pi.css";
import "@earendil-works/elanor-react/elanor.min.css";
import "@earendil-works/elanor-markdown/markdown.css";
import {
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, RefObject } from "react";
import { Chat, loadChat, screen } from "./chat-screen.tsx";
import { createRoot } from "react-dom/client";
import { AgentList, useSections } from "./agent-list.tsx";
import { callOf } from "./call-key.ts";
import type { Approvals } from "./approvals.tsx";
import { useWithoutAway } from "./away.ts";
import { followAppearance, useSkyAtTop } from "./color-scheme.ts";
import { tidyDevice } from "./device.ts";
import { preloadFastRender } from "./fast-render.ts";
import { awaitingWriter } from "./draft.ts";
import { departure, onDeparture, ownerSignal, session } from "./owner.ts";
import type { SignedOut } from "./owner.ts";
import { Notice } from "./notice.tsx";
import { startClouds } from "./cloud-acts.ts";
import { ChatCover, Loading } from "./cloud.tsx";
import type { Mood } from "./cloud.tsx";
import { useOpening } from "./opening.ts";
import { HeldPresses, useHeld } from "./held.tsx";
import { ListWrites } from "./list-writes.ts";
import { LaterDialog } from "./later-dialog.tsx";
import { applyDecisions, applyLiveBusy, applyPendingAnswers } from "./list-motion.ts";
import type { LiveBusy } from "./list-motion.ts";
import { liveCall } from "./live-call.ts";
import {
  back,
  go,
  showInstead,
  useAgents,
  useAnswer,
  useModels,
  useNarrow,
  useRoute,
  useSignInAgain,
} from "./hooks.ts";
import { focusOf, pruneKeys } from "./focus.ts";
import type { Item } from "./focus.ts";
import { evaluateFocusReturn, initialFocusReturn, onVisibilityChange } from "./focus-return.ts";
import type { FocusReturnState, VisibilityAwayState } from "./focus-return.ts";
import { useCardsAhead } from "./cards-ahead.ts";
import { MediaShown } from "./media.ts";
import { BackIcon } from "./icons.tsx";
import { focusInPlace, followKeyboard, resizeAboveKeyboard } from "./keyboard.ts";
import { useCrossing } from "./crossing.ts";
import type { Crossing } from "./crossing.ts";
import {
  Menu,
  MenuCloud,
  MenuContext,
  MenuMoodContext,
  PlaceBar,
  PlaceShade,
  PlainMenuButton,
  useMenu,
} from "./menu.tsx";
import type { MenuCounts } from "./menu.tsx";
import { meetLoadedScreen } from "./menu-cloud.ts";
import { loadNewest, useNewest } from "./newest.ts";
import {
  useBadge,
  useNotificationPresses,
  useNotificationsWhileSignedIn,
} from "./notifications.tsx";
import { note } from "./note.ts";
import { followRecording } from "./recording.ts";
import { NotSent } from "./not-sent.tsx";
import { hearRefusals, sendWhatWaits, takeBack } from "./outbox.ts";
import { Palette, useListNeeded } from "./palette.tsx";
import { useSaidKept } from "./said-here.ts";
import { ignoreRounds } from "./stirring.ts";
import { familyOf } from "../clients/pi-roam/shared/agent-tree.ts";
import { countNeeding } from "../clients/pi-roam/shared/needs-owner.ts";
import { scheduledCount } from "./scheduled.ts";
import { useOpened } from "./opened.ts";
import { projectsIn } from "./sections.ts";
import { pageAt } from "../src/page-route.ts";
import { lastPlace, PLACE_PATHS, placePath } from "./places.ts";
import type { Place } from "./places.ts";
import { dropDeviceAnswers, noteSignedIn, storedList, wasBootedFresh } from "./kept.ts";
import { answers, askAhead } from "./answers.ts";
import { keepShell } from "./shell.ts";
import { isStarting, useStartedPath, useStartWaits, useWithStarting } from "./starting.ts";
import { elementOf } from "./swipe.ts";
import { useSwipeBack } from "./swipe-back.ts";

const [Settings, loadSettings] = screen(async () => (await import("./settings.tsx")).Settings);
const [ModelsPage, loadModels] = screen(async () => (await import("./models-page.tsx")).ModelsPage);
const [Cost, loadCost] = screen(async () => (await import("./cost.tsx")).Cost);
const [NewAgent, loadNewAgent] = screen(async () => (await import("./new-agent.tsx")).NewAgent);
const [FocusView, loadFocus] = screen(async () => (await import("./focus-view.tsx")).FocusView);
const [ArchiveView, loadArchive] = screen(
  async () => (await import("./archive-view.tsx")).ArchiveView,
);
const [ScheduledView, loadScheduled] = screen(
  async () => (await import("./scheduled-view.tsx")).ScheduledView,
);

const first = {
  chat: loadChat,
  new: loadNewAgent,
  threads: loadFocus,
  focus: loadFocus,
  scheduled: loadScheduled,
  archive: loadArchive,
  models: loadModels,
  settings: loadSettings,
  cost: loadCost,
}[pageAt(location.pathname)?.screen ?? "threads"]();

function LoadingView({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section
      className="chat"
      aria-label={title}
      data-loading-screen={children === undefined ? "" : undefined}
    >
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All threads"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1>{title}</h1>
      </header>
      <div className="scroll">
        {children ?? (
          <div className="pad">
            <Loading />
          </div>
        )}
      </div>
    </section>
  );
}

const PLACE_TITLES = { focus: "Focus", scheduled: "Scheduled", archive: "Archive" };

function LoadedPlace({
  main,
  children,
}: {
  main: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    if (main.current !== null) {
      meetLoadedScreen(main.current);
    }
  }, [main]);
  return children;
}

function LoadingPlace({
  place,
  needs,
  onMenu,
}: {
  place: keyof typeof PLACE_TITLES;
  needs: number;
  onMenu: () => void;
}) {
  const title = PLACE_TITLES[place];
  return (
    <section
      className={place === "focus" ? "chat focus" : "chat"}
      aria-label={title}
      data-loading-screen=""
    >
      {place === "focus" ? (
        <header className="bar">
          <PlainMenuButton onPress={onMenu} />
          <h1>{title}</h1>
        </header>
      ) : (
        <PlaceBar title={title} needs={needs} isShown={false} hasCloudElsewhere onMenu={onMenu} />
      )}
      <div className="scroll">
        <div className="pad">
          <Loading />
        </div>
      </div>
    </section>
  );
}

// agent-rule (not a user rule): 2026-12-29 — Thomas picked "Focus if needed": the page opens on Focus when something needs him.
function useOpensOnFocus(
  isHome: boolean,
  items: ReadonlyArray<Item>,
  isReady: boolean,
  listVersion: number,
): boolean {
  const [focus, setFocus] = useState<FocusReturnState>(() =>
    initialFocusReturn(isHome, wasBootedFresh()),
  );
  const listVersionRef = useRef(listVersion);
  useLayoutEffect(() => {
    listVersionRef.current = listVersion;
  }, [listVersion]);
  const awayRef = useRef<VisibilityAwayState>({ phase: "visible" });
  useEffect(() => {
    const look = () => {
      const next = onVisibilityChange(
        awayRef.current,
        document.visibilityState,
        Date.now(),
        location.pathname === "/",
        listVersionRef.current,
      );
      awayRef.current = next.away;
      if (next.focus !== undefined) {
        setFocus(next.focus);
      }
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  const isArmed = focus.phase === "armed";
  useEffect(() => {
    if (!isArmed) {
      return undefined;
    }
    const stay = (event: Event) => {
      const onOpening = elementOf(event.target)?.closest("#opening") ?? null;
      if (onOpening === null) {
        setFocus({ phase: "settled" });
      }
    };
    const kinds = ["pointerdown", "keydown", "wheel"];
    for (const kind of kinds) {
      window.addEventListener(kind, stay, { capture: true, passive: true });
    }
    return () => {
      for (const kind of kinds) {
        window.removeEventListener(kind, stay, { capture: true });
      }
    };
  }, [isArmed]);
  const { opens, nextFocus } = evaluateFocusReturn(focus, { isHome, items, isReady, listVersion });
  if (nextFocus !== focus) {
    setFocus(nextFocus);
  }
  useLayoutEffect(() => {
    if (opens && location.pathname === "/") {
      showInstead("/focus");
    }
  }, [opens]);
  return opens;
}

const NOTHING: ReadonlySet<string> = new Set();
const EMPTY_AGENTS: ReadonlyArray<NonNullable<ReturnType<typeof useAgents>["agents"]>[number]> = [];

function StartingView({ id, task }: { id: string; task: string | undefined }) {
  const waits = useStartWaits(id);
  return (
    <LoadingView title={task ?? "Starting agent…"}>
      {task === undefined ? undefined : waits?.isRefused === true ? (
        <div className="rows not-sent">
          <div className="said">
            <p>{task}</p>
          </div>
          <NotSent id={id} task={task} leaves={() => back(placePath())} />
        </div>
      ) : (
        <div className="rows">
          <div className="said" data-leaving="">
            <p>{task}</p>
            <div className="acts">
              <span className="quiet">
                {waits === undefined ? (
                  "Sending…"
                ) : (
                  <>
                    {waits.why}{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        takeBack(waits.key);
                        go("/new", true);
                      }}
                    >
                      Edit
                    </button>
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      )}
    </LoadingView>
  );
}

function MenuShell({
  main,
  isOn,
  isNarrow,
  isInside,
  isOver,
  under,
  needs,
  counts,
  crossing,
  toggleRef,
  children,
}: {
  main: RefObject<HTMLElement | null>;
  isOn: boolean;
  isNarrow: boolean;
  isInside: boolean;
  isOver: boolean;
  under: Place;
  needs: number;
  counts: MenuCounts;
  crossing: Crossing | undefined;
  toggleRef: RefObject<() => void>;
  children: ReactNode;
}) {
  const menu = useMenu(main, isOn, under);
  useLayoutEffect(() => {
    toggleRef.current = menu.toggle;
  }, [toggleRef, menu.toggle]);
  useSkyAtTop(isNarrow && (menu.isOpen || (under === "focus" && !isOver)));
  const hasLinks = !isNarrow || menu.isOpen;
  useEffect(() => {
    if (!hasLinks) {
      return undefined;
    }
    const preload = () => {
      Promise.all([
        loadFocus(),
        loadScheduled(),
        loadArchive(),
        loadModels(),
        loadCost(),
        loadSettings(),
      ]).catch(() => {});
    };
    // On a phone, let the menu slide and cloud settle before parsing lazy route bundles.
    if (isNarrow) {
      const timer = setTimeout(preload, 500);
      return () => clearTimeout(timer);
    }
    const frame = requestAnimationFrame(preload);
    return () => cancelAnimationFrame(frame);
  }, [hasLinks, isNarrow]);
  const menuState = useMemo(
    () => ({ isOpen: menu.isOpen, picker: menu.picker }),
    [menu.isOpen, menu.picker],
  );
  const { close } = menu;
  const closeMenu = useCallback(() => close(), [close]);
  return (
    <MenuContext value={menuState}>
      <main
        ref={main}
        data-inside={isInside ? "" : undefined}
        data-over={isOver ? "" : undefined}
        data-place={under}
        data-crossing={crossing}
        data-menu={menu.isOpen ? "open" : undefined}
        data-menu-cut={menu.isAtOnce ? "" : undefined}
        // A jump to a heading also scrolls what hides its overflow, and nobody could scroll that back.
        onScroll={({ currentTarget }) => currentTarget.scrollTo({ behavior: "instant", top: 0 })}
      >
        {isNarrow && (
          <>
            <MenuCloud needs={needs} onPress={menu.toggle} />
            <Menu counts={counts} place={under} isOpen={menu.isOpen} onClose={menu.close} />
          </>
        )}
        {children}
        {isNarrow && <PlaceShade isOpen={menu.isOpen} onClose={closeMenu} />}
      </main>
    </MenuContext>
  );
}

function Page() {
  const route = useRoute();
  const narrow = useNarrow();
  const {
    agents: listed,
    approvals: rawApprovals,
    problem,
    refresh,
    writes,
    markRead,
    beginReply,
    listVersion,
  } = useAgents();
  const startedPath = useStartedPath(route.id);
  useEffect(() => {
    if (startedPath !== undefined) {
      showInstead(startedPath);
    }
  }, [startedPath]);
  const withoutAway = useWithoutAway(useWithStarting(listed));
  const { presses, sent, answers: pendingAnswers } = useHeld();
  const withAnswered = useMemo(
    () =>
      withoutAway === undefined ? undefined : applyPendingAnswers(withoutAway, pendingAnswers),
    [withoutAway, pendingAnswers],
  );
  const withDecided = useMemo(
    () => withAnswered && applyDecisions(withAnswered, rawApprovals.waiting, presses, sent),
    [withAnswered, rawApprovals.waiting, presses, sent],
  );
  const [liveBusy, setLiveBusy] = useState<LiveBusy & { leftAt?: number }>();
  if (liveBusy !== undefined && liveBusy.id !== route.id && liveBusy.leftAt === undefined) {
    setLiveBusy({ ...liveBusy, leftAt: listVersion });
  }
  const currentLive =
    liveBusy !== undefined &&
    (liveBusy.id === route.id || liveBusy.leftAt === undefined || liveBusy.leftAt === listVersion)
      ? liveBusy
      : undefined;
  const agents = useMemo(
    () => (withDecided === undefined ? undefined : applyLiveBusy(withDecided, currentLive)),
    [withDecided, currentLive],
  );
  useEffect(() => {
    if (
      liveBusy !== undefined &&
      liveBusy.id !== route.id &&
      liveBusy.leftAt === listVersion &&
      agents !== withDecided
    ) {
      void refresh();
    }
  }, [liveBusy, route.id, listVersion, agents, withDecided, refresh]);
  const approvals = useMemo<Approvals>(() => {
    if (rawApprovals.waiting.length === 0 && rawApprovals.problem === undefined) {
      return rawApprovals;
    }
    const asking = new Set(
      withAnswered?.flatMap((one) => (one.pendingApprovals > 0 ? [one.id] : [])),
    );
    return {
      waiting:
        rawApprovals.waiting.length === 0
          ? rawApprovals.waiting
          : rawApprovals.waiting.filter(
              (approval) =>
                asking.has(approval.agentId) &&
                !sent.has(`${approval.agentId}/${approval.taskId}/${approval.key}`),
            ),
      problem: asking.size > 0 ? rawApprovals.problem : undefined,
    };
  }, [withAnswered, rawApprovals, sent]);
  const onLiveBusy = useCallback(
    (busy: boolean | undefined) => {
      if (busy === undefined || route.id === undefined) {
        setLiveBusy((previous) => (previous?.id === route.id ? undefined : previous));
        return;
      }
      const id = route.id;
      setLiveBusy((previous) =>
        previous?.id === id && previous.busy === busy && previous.leftAt === undefined
          ? previous
          : { id, busy },
      );
    },
    [route.id],
  );
  const models = useModels();
  useNewest();
  const { report } = useHeld();
  useEffect(() => hearRefusals(report), [report]);
  const name = agents?.find((agent) => agent.id === route.id)?.name;
  const title =
    name ??
    (route.models
      ? "Models"
      : route.cost
        ? "Cost"
        : route.settings
          ? "Settings"
          : { ...PLACE_TITLES, threads: "Threads" }[route.place ?? "threads"]);
  useEffect(() => {
    document.title = title;
  }, [title]);
  useEffect(() => {
    const frame = requestAnimationFrame(askAhead);
    return () => cancelAnimationFrame(frame);
  }, []);
  useLayoutEffect(() => liveCall.arrived(), [route.id]);
  useNotificationPresses();
  useNotificationsWhileSignedIn(
    problem?.signedOut === true,
    agents !== undefined && problem === undefined,
  );
  const { sections, now } = useSections(agents);
  const needing = useMemo(
    () => (agents === undefined ? undefined : countNeeding(agents, now)),
    [agents, now],
  );
  useBadge(problem?.signedOut === true ? 0 : needing, listVersion);
  const [focusAt, setFocusAt] = useState<string>();
  const [dismissed, setDismissed] = useState(NOTHING);
  const dismiss = useCallback(
    (key: string, isGone = true) =>
      setDismissed((before) =>
        isGone ? new Set([...before, key]) : new Set([...before].filter((one) => one !== key)),
      ),
    [],
  );
  const rawItems = useMemo(
    () =>
      focusOf(
        sections,
        approvals.waiting.filter((approval) => !presses.has(callOf(approval))),
        now,
        focusAt,
      ),
    [sections, approvals.waiting, presses, now, focusAt],
  );
  const activeFocusKeys = useMemo(() => new Set(rawItems.map(({ key }) => key)), [rawItems]);
  const prunedDismissed = useMemo(
    () => (agents === undefined ? dismissed : pruneKeys(dismissed, activeFocusKeys)),
    [agents, dismissed, activeFocusKeys],
  );
  if (prunedDismissed !== dismissed) {
    setDismissed(prunedDismissed);
  }
  const items = useMemo(
    () => rawItems.filter(({ key }) => !prunedDismissed.has(key)),
    [rawItems, prunedDismissed],
  );

  const counts = useMemo(
    () => ({
      focus: items.length,
      threads: sections
        .filter(({ name }) => name !== "done" && name !== "shared")
        .reduce((sum, { nodes }) => sum + nodes.length, 0),
      scheduled: scheduledCount(agents ?? [], now),
    }),
    [items.length, sections, agents, now],
  );
  const opensOnFocus = useOpensOnFocus(
    route.path === "/",
    items,
    agents !== undefined,
    listVersion,
  );
  const shown = opensOnFocus ? "focus" : route.place;
  useCardsAhead(items, shown, focusAt);
  const under = shown ?? (narrow ? lastPlace() : "threads");
  const main = useRef<HTMLElement>(null);
  const crossing = useCrossing(main);
  const isLeaving = crossing === "threads" && under === "threads";
  const upper = isLeaving ? "focus" : under;
  const opened = useOpened(agents, route.id, now, !narrow || under === "threads");
  if (upper !== "focus" && focusAt !== undefined) {
    setFocusAt(undefined);
  }
  const [isFocusOpen, setFocusOpen] = useState(false);
  const markFocusOpen = useCallback(() => setFocusOpen(true), []);
  const isReady = agents !== undefined || problem !== undefined;
  const keepList = useListNeeded(!narrow || (under === "threads" && isReady));
  const isOver = shown === undefined;
  const isInside = shown !== "threads";
  const waitingForFocus = under === "focus" && !isOver && agents !== undefined && !isFocusOpen;
  useOpening(isReady && !waitingForFocus);
  const hasAgents = agents !== undefined;
  useEffect(() => {
    if (hasAgents && navigator.serviceWorker?.controller !== null) {
      // Safari can fetch the same module twice if it is being installed by a new service worker.
      Promise.all([loadChat(), loadNewAgent(), loadFocus()]).catch(() => {});
    }
  }, [hasAgents]);
  useSaidKept(hasAgents);
  const newKey = `${route.fresh} ${route.project ?? ""}`;
  useSwipeBack(
    main,
    route.id !== undefined &&
      (route.changes ||
        route.desktop ||
        route.terminal ||
        route.started ||
        route.portal !== undefined ||
        route.file !== undefined)
      ? `/a/${route.id}`
      : isOver
        ? PLACE_PATHS[under]
        : undefined,
    route.fresh ? newKey : route.path,
  );
  const toggleMenuRef = useRef<() => void>(() => {});
  const onMenu = useCallback(() => toggleMenuRef.current(), []);
  const working = useMemo(
    () =>
      sections
        .filter(({ name: one }) => one === "working" || one === "pinned")
        .flatMap(({ nodes }) => nodes)
        .filter((node) => familyOf(node).some(({ status }) => status === "running"))
        .map((node) => node.agent.name),
    [sections],
  );
  const projects = useMemo(
    () => (upper === "focus" ? projectsIn(sections) : []),
    [sections, upper],
  );
  const mood: Mood =
    items.length > 0 ? "open" : agents === undefined || working.length > 0 ? "glad" : "asleep";
  const placeShown = () => {
    switch (upper) {
      case "threads":
        return null;
      case "focus":
        return (
          <FocusView
            items={items}
            agents={agents ?? EMPTY_AGENTS}
            working={working}
            projects={projects}
            models={models}
            approvals={approvals}
            problem={problem}
            isShown={!isOver && !isLeaving}
            isReady={agents !== undefined}
            onOpen={markFocusOpen}
            onLook={setFocusAt}
            dismiss={dismiss}
            beginReply={beginReply}
            refresh={refresh}
            onMenu={onMenu}
          />
        );
      case "scheduled":
        return (
          <ScheduledView agents={agents} needs={items.length} isShown={!isOver} onMenu={onMenu} />
        );
      case "archive":
        return (
          <ArchiveView
            agents={agents ?? EMPTY_AGENTS}
            needs={items.length}
            isShown={!isOver}
            onMenu={onMenu}
          />
        );
    }
  };
  const page = (
    <MenuMoodContext value={mood}>
      <MenuShell
        main={main}
        isOn={narrow && !isOver}
        isNarrow={narrow}
        isInside={isInside}
        isOver={isOver}
        under={under}
        needs={items.length}
        counts={counts}
        crossing={crossing}
        toggleRef={toggleMenuRef}
      >
        <Palette agents={agents ?? EMPTY_AGENTS} selected={route.id} />
        <LaterDialog agents={agents ?? EMPTY_AGENTS} />
        {(keepList || under === "threads") && (
          <AgentList
            agents={agents}
            approvals={approvals}
            models={models}
            problem={problem}
            selected={route.id}
            opened={opened}
            isInSight={!narrow || !isInside}
            counts={counts}
            current={sections}
            now={now}
            onMenu={onMenu}
            refresh={refresh}
          />
        )}
        {upper !== "threads" && (
          <div
            className="place"
            data-under={isOver || isLeaving ? "" : undefined}
            inert={isOver || isLeaving}
          >
            <MediaShown value={!isOver && !isLeaving}>
              {/* React keeps the previous screen of a Suspense boundary, hidden with its open dialog, while the next one loads. */}
              <Suspense
                key={upper}
                fallback={<LoadingPlace place={upper} needs={items.length} onMenu={onMenu} />}
              >
                <LoadedPlace main={main}>{placeShown()}</LoadedPlace>
              </Suspense>
            </MediaShown>
          </div>
        )}
        {route.id !== undefined && isStarting(route.id) ? (
          <StartingView id={route.id} task={name} />
        ) : route.id !== undefined ? (
          <Suspense
            key="chat"
            fallback={
              <LoadingView title={name ?? "Thread"}>
                <div className="rows">
                  <ChatCover name={name} />
                </div>
              </LoadingView>
            }
          >
            <Chat
              key={route.id}
              id={route.id}
              agents={agents ?? []}
              listPending={agents === undefined && problem === undefined}
              rawAsks={withoutAway?.find((one) => one.id === route.id)?.asks}
              approvals={approvals}
              models={models}
              showChanges={route.changes}
              showDesktop={route.desktop}
              showTerminal={route.terminal}
              showStarted={route.started}
              portal={route.portal}
              file={route.file}
              refresh={refresh}
              markRead={markRead}
              onReply={beginReply}
              onLiveBusy={onLiveBusy}
            />
          </Suspense>
        ) : route.models ? (
          <Suspense key="models" fallback={<LoadingView title="Models" />}>
            <ModelsPage list={{ value: agents, problem }} />
          </Suspense>
        ) : route.cost ? (
          <Suspense key="cost" fallback={<LoadingView title="Cost" />}>
            <Cost list={{ value: agents, problem }} />
          </Suspense>
        ) : route.settings ? (
          <Suspense key="settings" fallback={<LoadingView title="Settings" />}>
            <Settings part={route.settingsPart} agents={agents} />
          </Suspense>
        ) : route.fresh || (!narrow && under === "threads") ? (
          <Suspense key="new" fallback={<LoadingView title="New thread" />}>
            <NewAgent
              key={newKey}
              models={models}
              agents={agents ?? []}
              checkedStarts={listVersion > 0 && agents !== undefined}
              project={route.project}
              onStarted={refresh}
            />
          </Suspense>
        ) : null}
      </MenuShell>
    </MenuMoodContext>
  );
  return <ListWrites value={writes}>{page}</ListWrites>;
}

function SignedOutPage({ reason }: { reason: SignedOut }) {
  useOpening(true);
  useSignInAgain(!reason.wasWriting && !reason.elsewhere);
  useNotificationsWhileSignedIn(true, false);
  useBadge(0);
  useLayoutEffect(() => {
    document.title = "Signed out";
  }, []);
  return (
    <section className="sign-in">
      <Notice problem={{ text: reason.message, signedOut: true }} />
    </section>
  );
}

function Resume({ ready }: { ready: () => void }) {
  const { value, isWhole, problem, refresh } = useAnswer(answers.person);
  useOpening(true);
  useEffect(() => {
    if (value !== undefined && isWhole) {
      noteSignedIn(value.owner);
      ready();
    }
  }, [value, isWhole, ready]);
  return (
    <section className="sign-in">
      {problem === undefined ? (
        <Loading what="workspace" />
      ) : (
        <Notice problem={problem} retry={() => void refresh()} />
      )}
    </section>
  );
}

function resumeWork(): void {
  if (ownerSignal.aborted) {
    return;
  }
  tidyDevice();
  sendWhatWaits();
}

storedList();
const waiting = session?.owner === undefined && awaitingWriter();
if (!waiting) {
  resumeWork();
}

function Account() {
  const reason = useSyncExternalStore(onDeparture, () => departure);
  const [waitingForWriter, setWaiting] = useState(waiting);
  const ready = useCallback(() => {
    resumeWork();
    setWaiting(false);
  }, []);
  if (reason !== undefined) {
    return <SignedOutPage reason={reason} />;
  }
  if (waitingForWriter) {
    return <Resume ready={ready} />;
  }
  return (
    <HeldPresses>
      <Page />
    </HeldPresses>
  );
}

const fastRenderReady = preloadFastRender();
// agent-default (not a user rule): 2027-01-01 — a fetch that never settles, as on an iPhone on 1 January, kept the cloud up for good.
const AT_MOST_BEFORE_DRAWING_MS = 3000;
followAppearance();
keepShell();
ignoreRounds();
startClouds();
followRecording();

resizeAboveKeyboard();
focusInPlace();
if (window.visualViewport !== null) {
  followKeyboard(window.visualViewport);
}

const root = document.querySelector("#root");
if (root !== null) {
  const drawn = createRoot(root, {
    onUncaughtError: (error, { componentStack }) => {
      note("page broke", { error: String(error), under: componentStack?.slice(0, 1500) ?? null });
      reportError(error);
      if (dropDeviceAnswers()) {
        location.reload();
      } else {
        void loadNewest();
      }
    },
  });
  await Promise.race([
    Promise.allSettled([first, fastRenderReady]),
    new Promise((resolve) => {
      setTimeout(resolve, AT_MOST_BEFORE_DRAWING_MS);
    }),
  ]);
  drawn.render(
    <StrictMode>
      <Account />
    </StrictMode>,
  );
}
