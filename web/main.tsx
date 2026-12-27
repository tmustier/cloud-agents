import "./page.css";
import "@earendil-works/elanor-fonts/niphra-sans.css";
import "@earendil-works/elanor-fonts/niphra-mono.css";
import "@earendil-works/design-tokens/pi.css";
import "@earendil-works/elanor-react/elanor.min.css";
import "@earendil-works/elanor-markdown/markdown.css";
import { StrictMode, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { AgentList } from "./agent-list.tsx";
import { useApprovals } from "./approvals.tsx";
import { useWithoutAway } from "./away.ts";
import { Chat } from "./chat.tsx";
import { tidyDevice } from "./device.ts";
import { HeldPresses } from "./held.tsx";
import { LaterDialog } from "./later-dialog.tsx";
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
  const { agents: listed, problem, refresh } = useAgents();
  const agents = useWithoutAway(listed);
  const approvals = useApprovals(agents);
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
          agents={agents ?? []}
          approvals={approvals}
          models={models}
          showChanges={route.changes}
          showDesktop={route.desktop}
          portal={route.portal}
          refresh={refresh}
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
