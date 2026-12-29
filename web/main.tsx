import "./page.css";
import "@earendil-works/elanor-fonts/niphra-sans.css";
import "@earendil-works/elanor-fonts/niphra-mono.css";
import "@earendil-works/design-tokens/pi.css";
import "@earendil-works/elanor-react/elanor.min.css";
import "@earendil-works/elanor-markdown/markdown.css";
import {
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { AgentList } from "./agent-list.tsx";
import type { Approvals } from "./approvals.tsx";
import { useWithoutAway } from "./away.ts";
import { tidyDevice } from "./device.ts";
import { Loading, useOpening } from "./cloud.tsx";
import { HeldPresses, useHeld } from "./held.tsx";
import { LaterDialog } from "./later-dialog.tsx";
import { applyLiveBusy, applyPendingAnswers } from "./list-motion.ts";
import type { LiveBusy } from "./list-motion.ts";
import { liveCall } from "./live-call.ts";
import {
  back,
  go,
  showInstead,
  useAgents,
  useModels,
  useNarrow,
  useRoute,
  useSignInAgain,
} from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { followKeyboard } from "./keyboard.ts";
import { loadNewest, useNewest } from "./newest.ts";
import { useNotificationPresses, useNotificationsWhileSignedIn } from "./notifications.tsx";
import { hearRefusals, sendWhatWaits, takeBack } from "./outbox.ts";
import { Palette } from "./palette.tsx";
import { keepShell } from "./shell.ts";
import { isStarting, useStartedPath, useStartWaits, useWithStarting } from "./starting.ts";
import { useSwipeBack } from "./swipe-back.ts";

const loadChat = () => import("./chat.tsx");
const loadNewAgent = () => import("./new-agent.tsx");
const loadScheduled = () => import("./scheduled-view.tsx");
const loadSettings = () => import("./settings.tsx");
const loadUsage = () => import("./usage.tsx");
const Chat = lazy(() => loadChat().then((m) => ({ default: m.Chat })));
const NewAgent = lazy(() => loadNewAgent().then((m) => ({ default: m.NewAgent })));
const ScheduledView = lazy(() => loadScheduled().then((m) => ({ default: m.ScheduledView })));
const Settings = lazy(() => loadSettings().then((m) => ({ default: m.Settings })));
const Usage = lazy(() => loadUsage().then((m) => ({ default: m.Usage })));

if (location.pathname.startsWith("/a/")) {
  void loadChat();
} else if (location.pathname === "/new") {
  void loadNewAgent();
} else if (location.pathname === "/scheduled") {
  void loadScheduled();
} else if (location.pathname.startsWith("/settings")) {
  void loadSettings();
} else if (location.pathname === "/usage") {
  void loadUsage();
}

function LoadingView({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="chat" aria-label={title}>
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back("/")}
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

/** An agent the Worker has not started yet, with what it is to do. */
function StartingView({ id, task }: { id: string; task: string | undefined }) {
  const waits = useStartWaits(id);
  return (
    <LoadingView title={task ?? "Starting agent…"}>
      {task === undefined ? undefined : (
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

function Page() {
  const route = useRoute();
  const narrow = useNarrow();
  const {
    agents: listed,
    approvals: rawApprovals,
    problem,
    refresh,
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
  const { sent, answers: pendingAnswers } = useHeld();
  const withAnswered = useMemo(
    () =>
      withoutAway === undefined ? undefined : applyPendingAnswers(withoutAway, pendingAnswers),
    [withoutAway, pendingAnswers],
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
    () => (withAnswered === undefined ? undefined : applyLiveBusy(withAnswered, currentLive)),
    [withAnswered, currentLive],
  );
  useEffect(() => {
    if (
      liveBusy !== undefined &&
      liveBusy.id !== route.id &&
      liveBusy.leftAt === listVersion &&
      agents !== withAnswered
    ) {
      void refresh();
    }
  }, [liveBusy, route.id, listVersion, agents, withAnswered, refresh]);
  const approvals = useMemo<Approvals>(() => {
    const asking = new Set(agents?.flatMap((one) => (one.pendingApprovals > 0 ? [one.id] : [])));
    return {
      waiting: rawApprovals.waiting.filter(
        (approval) =>
          asking.has(approval.agentId) &&
          !sent.has(`${approval.agentId}/${approval.taskId}/${approval.key}`),
      ),
      problem: asking.size > 0 ? rawApprovals.problem : undefined,
    };
  }, [agents, rawApprovals, sent]);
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
  useSignInAgain(problem?.signedOut === true);
  useNewest();
  const { report } = useHeld();
  useEffect(() => hearRefusals(report), [report]);
  const name = agents?.find((agent) => agent.id === route.id)?.name;
  useEffect(() => {
    document.title =
      name ??
      (route.scheduled
        ? "Scheduled"
        : route.usage
          ? "Usage"
          : route.settings
            ? "Settings"
            : "Agents");
  }, [name, route.scheduled, route.usage, route.settings]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void loadChat();
      void loadNewAgent();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const place = route.id ?? `${route.path} ${route.project ?? ""}`;
  useEffect(() => liveCall.arrive(place), [place]);
  useNotificationPresses();
  useNotificationsWhileSignedIn(
    problem?.signedOut === true,
    agents !== undefined && problem === undefined,
  );
  const isInside =
    route.id !== undefined || route.fresh || route.scheduled || route.usage || route.settings;
  useOpening(agents !== undefined || problem !== undefined);
  const main = useRef<HTMLElement>(null);
  useSwipeBack(
    main,
    route.id !== undefined && (route.changes || route.desktop || route.portal !== undefined)
      ? `/a/${route.id}`
      : isInside
        ? "/"
        : undefined,
  );
  return (
    <main ref={main} data-inside={isInside ? "" : undefined}>
      <Palette agents={agents ?? []} selected={route.id} />
      <LaterDialog refresh={refresh} />
      <AgentList
        agents={agents}
        approvals={approvals}
        models={models}
        problem={problem}
        selected={route.id}
        isInSight={!narrow || !isInside}
        refresh={refresh}
        onPrefetchScheduled={() => void loadScheduled()}
        onPrefetchUsage={() => void loadUsage()}
        onPrefetchSettings={() => void loadSettings()}
      />
      {route.id !== undefined && isStarting(route.id) ? (
        <StartingView id={route.id} task={name} />
      ) : route.id !== undefined ? (
        <Suspense fallback={<LoadingView title={name ?? "Agent"} />}>
          <Chat
            key={route.id}
            id={route.id}
            agents={agents ?? []}
            rawAsks={withoutAway?.find((one) => one.id === route.id)?.asks}
            approvals={approvals}
            models={models}
            showChanges={route.changes}
            showDesktop={route.desktop}
            portal={route.portal}
            refresh={refresh}
            markRead={markRead}
            onReply={beginReply}
            onLiveBusy={onLiveBusy}
          />
        </Suspense>
      ) : route.scheduled ? (
        <Suspense fallback={<LoadingView title="Scheduled" />}>
          <ScheduledView agents={agents ?? []} refresh={refresh} />
        </Suspense>
      ) : route.usage ? (
        <Suspense fallback={<LoadingView title="Usage" />}>
          <Usage agents={agents ?? []} />
        </Suspense>
      ) : route.settings ? (
        <Suspense fallback={<LoadingView title="Settings" />}>
          <Settings part={route.settingsPart} agents={agents} />
        </Suspense>
      ) : route.fresh || !narrow ? (
        <Suspense fallback={<LoadingView title="New agent" />}>
          <NewAgent
            key={`${route.fresh} ${route.project ?? ""}`}
            models={models}
            agents={agents ?? []}
            checkedStarts={listVersion > 0 || problem !== undefined}
            project={route.project}
            onStarted={refresh}
          />
        </Suspense>
      ) : null}
    </main>
  );
}

tidyDevice();
sendWhatWaits();
keepShell();

if (window.visualViewport !== null) {
  followKeyboard(window.visualViewport);
}

const root = document.querySelector("#root");
if (root !== null) {
  createRoot(root, {
    onUncaughtError: (error) => {
      reportError(error);
      void loadNewest();
    },
  }).render(
    <StrictMode>
      <HeldPresses>
        <Page />
      </HeldPresses>
    </StrictMode>,
  );
}
