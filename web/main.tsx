import "./page.css";
import "@earendil-works/elanor-fonts/niphra-sans.css";
import "@earendil-works/elanor-fonts/niphra-mono.css";
import "@earendil-works/design-tokens/pi.css";
import "@earendil-works/elanor-react/elanor.min.css";
import "@earendil-works/elanor-markdown/markdown.css";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentList } from "./agent-list.tsx";
import type { Approvals } from "./approvals.tsx";
import { useWithoutAway } from "./away.ts";
import { Chat } from "./chat.tsx";
import { tidyDevice } from "./device.ts";
import { HeldPresses, useHeld } from "./held.tsx";
import { LaterDialog } from "./later-dialog.tsx";
import { applyLiveBusy } from "./list-motion.ts";
import type { LiveBusy } from "./list-motion.ts";
import { useAgents, useModels, useRoute, useSignInAgain } from "./hooks.ts";
import { NewAgent } from "./new-agent.tsx";
import { Newer } from "./newer.tsx";
import { useNotificationPresses, useNotificationsWhileSignedIn } from "./notifications.tsx";
import { Palette } from "./palette.tsx";
import { Settings } from "./settings.tsx";
import { useSwipeBack } from "./swipe-back.ts";
import { Usage } from "./usage.tsx";

function Page() {
  const route = useRoute();
  const { agents: listed, approvals: rawApprovals, problem, refresh } = useAgents();
  const withoutAway = useWithoutAway(listed);
  const { sent } = useHeld();
  const [liveBusy, setLiveBusy] = useState<LiveBusy>();
  const currentLive = liveBusy?.id === route.id ? liveBusy : undefined;
  const agents = useMemo(
    () => (withoutAway === undefined ? undefined : applyLiveBusy(withoutAway, currentLive)),
    [withoutAway, currentLive],
  );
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
        setLiveBusy(undefined);
        return;
      }
      const id = route.id;
      setLiveBusy((previous) =>
        previous?.id === id && previous.busy === busy ? previous : { id, busy },
      );
    },
    [route.id],
  );
  const models = useModels();
  useSignInAgain(problem?.signedOut === true);
  const name = agents?.find((agent) => agent.id === route.id)?.name;
  useEffect(() => {
    document.title = name ?? (route.usage ? "Usage" : route.settings ? "Settings" : "Agents");
  }, [name, route.usage, route.settings]);
  useNotificationPresses();
  useNotificationsWhileSignedIn(
    problem?.signedOut === true,
    agents !== undefined && problem === undefined,
  );
  const isInside = route.id !== undefined || route.fresh || route.usage || route.settings;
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
        problem={problem}
        selected={route.id}
        refresh={refresh}
      />
      {route.id !== undefined ? (
        <Chat
          key={route.id}
          id={route.id}
          agents={withoutAway ?? []}
          approvals={approvals}
          models={models}
          showChanges={route.changes}
          showDesktop={route.desktop}
          portal={route.portal}
          refresh={refresh}
          onLiveBusy={onLiveBusy}
        />
      ) : route.usage ? (
        <Usage agents={agents ?? []} />
      ) : route.settings ? (
        <Settings />
      ) : (
        <NewAgent
          key={`${route.fresh} ${route.project ?? ""}`}
          models={models}
          project={route.project}
          onStarted={refresh}
        />
      )}
    </main>
  );
}

/** iOS lays the page out under its keyboard; only the visual viewport knows what is left. */
function followKeyboard(viewport: VisualViewport) {
  const fit = () => {
    document.documentElement.style.setProperty(
      "--page-height",
      `${viewport.height * viewport.scale}px`,
    );
    if (viewport.scale === 1) {
      window.scrollTo(0, 0);
    }
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  fit();
}

tidyDevice();

if (window.visualViewport !== null) {
  followKeyboard(window.visualViewport);
}

const root = document.querySelector("#root");
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <Newer />
      <HeldPresses>
        <Page />
      </HeldPresses>
    </StrictMode>,
  );
}
