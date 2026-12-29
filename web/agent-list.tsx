import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { KeepOffIcon } from "@earendil-works/elanor-icons-react/keep-off";
import { MarkChatUnreadIcon } from "@earendil-works/elanor-icons-react/mark-chat-unread";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { Popover } from "@earendil-works/elanor-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, RefObject } from "react";
import { isAwaiting, signOf } from "../clients/pi-roam/agent-groups.ts";
import type { Mark } from "../clients/pi-roam/agent-groups.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/agent-landing.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import {
  ancestorsOf,
  canArchive,
  familyOf,
  isInPlay,
  treeOf,
} from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { isBack, isPutOffIn } from "../clients/pi-roam/later.ts";
import { moveOf } from "../clients/pi-roam/whose-move.ts";
import { receiptOf, runWords, toldRun } from "../clients/pi-roam/schedule-label.ts";
import { api } from "./api.ts";
import type { Models } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import {
  Loading,
  NappingCloud,
  BusyCloud,
  PulledCloud,
  SunnyCloud,
  useAllClear,
} from "./cloud.tsx";
import { archivePlan } from "./archive.ts";
import type { Approvals } from "./approvals.tsx";
import { markOf } from "./device.ts";
import { ticks } from "./haptics.ts";
import { AddToHomeScreen } from "./home-screen.tsx";
import { HoldNew } from "./hold-new.tsx";
import { useDragNew } from "./drag-new.ts";
import { go, newIn, problemOf, useNarrow, useReducedMotion } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { ChevronIcon, DoneIcon, MoreIcon, NewIcon, SearchIcon } from "./icons.tsx";
import { fetchAhead, warmStream } from "./kept.ts";
import { dueWords } from "./later.ts";
import { useBringBack } from "./away.ts";
import { useAskArchive, askLater } from "./later-dialog.tsx";
import "./list-motion.css";
import { FlipScope, InteractionGate } from "./list-motion.ts";
import type { AgentMeta } from "./list-motion.ts";
import { Notice } from "./notice.tsx";
import { Notifications } from "./notifications.tsx";
import { openSearch, SearchTrigger } from "./palette.tsx";
import { glidesUnderFinger } from "./row-glide.ts";
import type { RowGlide } from "./row-glide.ts";
import { jobsOf, jobsSummary } from "./scheduled.ts";
import {
  dueOf,
  inProject,
  keep,
  keepsSection,
  missedIn,
  needsOwner,
  projectsIn,
  SECTIONS,
  sectionsOf,
} from "./sections.ts";
import type { InProject, Kept, SectionName } from "./sections.ts";
import { childOrder, startedWords } from "./started.ts";
import { isSpoken, isStarting, rowIdOf, useStartWaits } from "./starting.ts";
import { followSwipes } from "./swipe.ts";
import { nameIn, useWorkspace } from "./workspace.ts";

const FOLDED: ReadonlySet<string> = new Set(["done", "archived", "later"]);

// agent-default (not a user rule): 2026-12-27 — how many likely-next chats are prefetched in the background.
const MOST_AHEAD = 6;

// agent-default (not a user rule): 2026-12-26 — how wide each button behind a swiped row is, and how far a row goes to mark it.
const ACT_WIDTH = 84;
// agent-default (not a user rule): 2026-12-26 — pixels per millisecond from which a short swipe opens a row.
const FLICK = 0.5;
// agent-default (not a user rule): 2026-12-26 — the screen's edges belong to the browser's own way back and forward.
const EDGE = 24;
// agent-default (not a user rule): 2026-12-26 — how much more sideways than up or down a row's swipe has to start.
const SIDEWAYS = 1.5;
// agent-default (not a user rule): 2026-12-26 — how soon after a swiped row closes a press on it opens the agent again.
const CLOSED_MS = 400;

/** The row a finger moved aside, and whether its buttons stay in view. */
type Swiped = { id: string; isOpen: boolean };

/** `run` asks the Worker for something; `ask` only opens what asks the person more. */
type RowAct = { name: string; label: string } & (
  | { run: () => Promise<void> }
  | { ask: () => void }
);

const SwipedContext = createContext<{
  swiped: Swiped | undefined;
  actsOf: (agent: AgentRow) => Array<RowAct>;
  markOf: (agent: AgentRow) => RowAct | undefined;
  changes: ReadonlyMap<string, Problem | "pending">;
  act: (id: string, act: RowAct) => void;
  /** Whether a press on a row is the one that just closed another's buttons. */
  justClosed: () => boolean;
}>({
  swiped: undefined,
  actsOf: () => [],
  markOf: () => undefined,
  changes: new Map(),
  act: () => {},
  justClosed: () => false,
});

export function ago(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// agent-default (not a user rule): 2026-12-27 — maximum time a pointer press defers incoming list polls.
const POINTER_HOLD_MS = 1500;

type ListData = {
  readonly agents: ReadonlyArray<AgentRow> | undefined;
  readonly approvals: Approvals;
};

const sameListData = (a: ListData, b: ListData) =>
  a.agents === b.agents && a.approvals === b.approvals;

function useDeferredListData(
  agents: ReadonlyArray<AgentRow> | undefined,
  approvals: Approvals,
  scroller: RefObject<HTMLDivElement | null>,
  isSwiping: boolean,
): ListData {
  const [gate] = useState(() => new InteractionGate<ListData>({ agents, approvals }, sameListData));
  useLayoutEffect(() => {
    gate.receive({ agents, approvals });
  }, [gate, agents, approvals]);
  useEffect(() => {
    gate.setSwiping(isSwiping);
  }, [gate, isSwiping]);
  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      clearTimeout(timer);
      timer = undefined;
      gate.setPressed(false);
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      clearTimeout(timer);
      gate.setPressed(true);
      timer = setTimeout(release, POINTER_HOLD_MS);
    };
    element.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [gate, scroller]);
  return useSyncExternalStore(gate.subscribe, gate.getSnapshot);
}

function keepRowsInView(notice: HTMLDivElement | null) {
  const scroll = notice?.parentElement;
  if (!notice || !scroll) {
    return;
  }
  const resize = new ResizeObserver(() => {
    scroll.style.scrollPaddingBlockStart = `${notice.offsetHeight}px`;
  });
  resize.observe(notice);
  return () => {
    resize.disconnect();
    scroll.style.scrollPaddingBlockStart = "";
  };
}

export function AgentList({
  agents: incomingAgents,
  approvals: incomingApprovals,
  models,
  problem,
  selected,
  isInSight,
  refresh,
  onPrefetchScheduled,
  onPrefetchUsage,
  onPrefetchSettings,
}: {
  agents: ReadonlyArray<AgentRow> | undefined;
  approvals: Approvals;
  models: Models | undefined;
  problem: Problem | undefined;
  selected: string | undefined;
  /** Whether nothing lies over it, as a chat does on a phone. */
  isInSight: boolean;
  refresh: () => Promise<void>;
  onPrefetchScheduled?: () => void;
  onPrefetchUsage?: () => void;
  onPrefetchSettings?: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const swipes = useRowSwipes(incomingAgents ?? [], refresh);
  const isSwiping = swipes.context.swiped !== undefined && !swipes.context.swiped.isOpen;
  const { agents, approvals } = useDeferredListData(
    incomingAgents,
    incomingApprovals,
    swipes.scroller,
    isSwiping,
  );
  const { sections, now } = useSections(agents, useKept(agents, selected));
  const scheduled = jobsSummary(jobsOf(agents ?? []), now);
  const [folds, toggleFold] = useFolds();
  const [layoutVersion, setLayoutVersion] = useState(0);
  const bumpLayout = useCallback(() => setLayoutVersion((version) => version + 1), []);
  const projects = projectsIn(sections);
  const [picked, setPicked] = useState<{ id: string | undefined }>();
  const project = picked && projects.find(({ id }) => id === picked.id);
  if (picked !== undefined && (project === undefined || projects.length < 2)) {
    setPicked(undefined);
  }
  const elsewhere = {
    ...approvals,
    waiting: approvals.waiting.filter((approval) => approval.agentId !== selected),
  };
  const isShown = (node: AgentNode) => project === undefined || inProject(node, project.id);
  const others = sections
    .flatMap(({ name, nodes, resting }) => [
      ...nodes.filter((node) => name === "later" || !isShown(node)),
      ...resting.filter((node) => !isShown(node)),
    ])
    .flatMap(familyOf);
  const cards = {
    ...elsewhere,
    waiting: elsewhere.waiting.filter(({ agentId }) => !others.some(({ id }) => id === agentId)),
  };
  const onCards = new Set(cards.waiting.map(({ agentId }) => agentId));
  const shown = sections.flatMap(({ nodes, resting, ...section }) => {
    const inIt = { nodes: nodes.filter(isShown), resting: resting.filter(isShown) };
    return inIt.nodes.length + inIt.resting.length === 0 ? [] : [{ ...section, ...inIt }];
  });
  const { meta, sectionCounts } = useMemo(() => {
    const nextMeta = new Map<string, AgentMeta>();
    const counts = new Map<SectionName, number>();
    for (const { name, nodes, resting } of shown) {
      const folded = folds.has(name);
      counts.set(name, nodes.length + resting.length);
      for (const node of [...nodes, ...resting]) {
        nextMeta.set(rowIdOf(node.agent.id), { section: name, mark: signOf(node), folded });
      }
    }
    return { meta: nextMeta, sectionCounts: counts };
  }, [shown, folds]);
  const knownIds = useRef<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    if (agents === undefined) {
      return;
    }
    const previous = knownIds.current;
    const current = new Set(agents.map((agent) => agent.id));
    knownIds.current = current;
    const isNew = (id: string) => previous?.has(id) === false;
    const arrived =
      agents.find(({ id }) => isStarting(id) && isNew(id))?.id ??
      (selected !== undefined && isNew(selected) ? selected : undefined);
    if (arrived !== undefined) {
      const row = swipes.scroller.current?.querySelector<HTMLElement>(
        `a[data-agent="${CSS.escape(arrived)}"]`,
      );
      const isStill = reducedMotion || !isInSight;
      row?.scrollIntoView({ block: "nearest", behavior: isStill ? "auto" : "smooth" });
    }
  }, [agents, selected, reducedMotion, isInSight, swipes.scroller]);
  const aheadTargets = useMemo(() => {
    const rank = (agent: AgentRow): number => {
      if (agent.needsYou !== undefined) {
        return 0;
      }
      if (agent.unread === true) {
        return 1;
      }
      if (agent.status === "running") {
        return 2;
      }
      if (agent.pinned === true) {
        return 3;
      }
      return 4;
    };
    return (agents ?? [])
      .filter(
        (agent) => agent.archivedAt === undefined && agent.id !== selected && !isStarting(agent.id),
      )
      .toSorted((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
      .slice(0, MOST_AHEAD)
      .map((agent) => `${agent.id}:${agent.updatedAt}`)
      .join(" ");
  }, [agents, selected]);
  useEffect(() => {
    for (const pair of aheadTargets === "" ? [] : aheadTargets.split(" ")) {
      const sep = pair.lastIndexOf(":");
      const id = pair.slice(0, sep);
      const updatedAt = Number(pair.slice(sep + 1));
      fetchAhead(id, Number.isFinite(updatedAt) ? updatedAt : undefined);
    }
  }, [aheadTargets]);
  const start = project === undefined ? "/new" : newIn(project.id);
  const startLabel = project?.id === undefined ? "New agent" : `New agent in ${project.name}`;
  const alreadyHere = location.pathname + location.search === start;
  const pressNew = () => {
    const box = document.querySelector<HTMLElement>(
      '.chat[aria-label="New agent"] [role="textbox"]',
    );
    if (alreadyHere && box !== null) {
      box.focus();
    } else {
      go(start);
    }
  };
  const dragNew = useDragNew(swipes.scroller, pressNew);
  const filterKey = project === undefined ? "all" : (project.id ?? "none");
  const approvalsKey = `${cards.waiting.map(({ agentId, taskId, key }) => `${agentId}/${taskId}/${key}`).join(",")}#${cards.problem?.text ?? ""}`;
  const asking = sections
    .filter(({ name }) => name === "pinned" || name === "needsYou")
    .flatMap(({ nodes }) => nodes)
    .filter((node) => needsOwner(node, now)).length;
  const isAllClear = useAllClear(agents === undefined ? undefined : asking, isInSight);
  const isAnyWorking = agents?.some(
    ({ status, access, archivedAt }) =>
      status === "running" && access === undefined && archivedAt === undefined,
  );
  const hasFilters = projects.length > 1;
  const filters = <Projects projects={projects} picked={project} onPick={setPicked} />;
  return (
    <section className="list" aria-label="Agents">
      <header className="bar">
        <h1 className="sr-only">Agents</h1>
        <SearchTrigger />
        {swipes.narrow && hasFilters && filters}
        <div className="buttons">
          <button
            type="button"
            className="icon only-narrow"
            aria-label="Search"
            onClick={openSearch}
          >
            <SearchIcon />
          </button>
          <ListMenu
            scheduled={scheduled}
            onPrefetchScheduled={onPrefetchScheduled}
            onPrefetchUsage={onPrefetchUsage}
            onPrefetchSettings={onPrefetchSettings}
          />
          {!swipes.narrow && (
            <button
              type="button"
              className="icon drags"
              aria-label={startLabel}
              aria-current={alreadyHere ? "page" : undefined}
              title={`${startLabel}. Drag it onto a project to start one there.`}
              {...dragNew}
            >
              <NewIcon />
            </button>
          )}
        </div>
      </header>
      <PulledCloud scroller={swipes.scroller} />
      <div className="scroll" ref={swipes.scroller}>
        {!swipes.narrow && hasFilters && filters}
        {problem !== undefined && (
          <div className="list-problem" ref={keepRowsInView}>
            <Notice problem={problem} />
          </div>
        )}
        {agents === undefined && problem === undefined && (
          <div className="pad">
            <Loading />
          </div>
        )}
        {agents?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
        <FlipScope
          scroller={swipes.scroller}
          meta={meta}
          sectionCounts={sectionCounts}
          approvalsKey={approvalsKey}
          filterKey={filterKey}
          selected={selected === undefined ? undefined : rowIdOf(selected)}
          reducedMotion={reducedMotion}
          layoutVersion={layoutVersion}
        >
          {!shown.some(({ name }) => name === "needsYou") &&
            (cards.waiting.length > 0 || cards.problem !== undefined) && (
              <div data-flip-id="approvals:top" data-flip-section="needsYou">
                <ApprovalCards approvals={cards} agents={agents ?? []} />
              </div>
            )}
          <SwipedContext value={swipes.context}>
            {shown.map(({ name, heading, nodes, resting }) => (
              <Group
                key={name}
                id={name}
                heading={heading}
                agents={agents ?? []}
                nodes={nodes}
                resting={resting}
                selected={selected}
                now={now}
                folded={folds.has(name)}
                onToggle={() => toggleFold(name)}
                onLayoutChange={bumpLayout}
                refresh={refresh}
                cards={
                  name === "needsYou" &&
                  (cards.waiting.length > 0 || cards.problem !== undefined) ? (
                    <div data-flip-id="approvals:needsYou" data-flip-section="needsYou">
                      <ApprovalCards approvals={cards} agents={agents ?? []} />
                    </div>
                  ) : undefined
                }
                onCards={onCards}
              />
            ))}
          </SwipedContext>
        </FlipScope>
        {isAnyWorking !== undefined && !isAllClear && <NappingCloud isAsleep={!isAnyWorking} />}
      </div>
      {isAllClear && <SunnyCloud />}
      {swipes.narrow && swipes.context.swiped === undefined && (
        <HoldNew
          label={startLabel}
          recent={projects}
          project={project}
          models={models}
          onPress={pressNew}
          onStarted={refresh}
        />
      )}
    </section>
  );
}

/** What the list's bar has no room for. */
function ListMenu({
  scheduled: { count, isMissing },
  onPrefetchScheduled,
  onPrefetchUsage,
  onPrefetchSettings,
}: {
  scheduled: { count: number; isMissing: boolean };
  onPrefetchScheduled: (() => void) | undefined;
  onPrefetchUsage: (() => void) | undefined;
  onPrefetchSettings: (() => void) | undefined;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger className="icon" aria-label="Settings and more">
        <MoreIcon />
        {isMissing && <span className="dot" aria-hidden="true" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={4}>
          <Popover.Popup className="list-menu" aria-label="Settings and more">
            <Popover.Close
              className="menu-item"
              onPointerDown={onPrefetchScheduled}
              onPointerEnter={onPrefetchScheduled}
              onClick={() => go("/scheduled")}
            >
              <span>Scheduled</span>
              {isMissing ? (
                <span className="retrying count">A run is missing</span>
              ) : (
                count > 0 && <span className="quiet count">{count}</span>
              )}
            </Popover.Close>
            <Popover.Close
              className="menu-item"
              onPointerDown={onPrefetchUsage}
              onPointerEnter={onPrefetchUsage}
              onClick={() => go("/usage")}
            >
              Usage
            </Popover.Close>
            <AddToHomeScreen />
            <Notifications />
            <Popover.Close
              className="menu-item"
              onPointerDown={onPrefetchSettings}
              onPointerEnter={onPrefetchSettings}
              onClick={() => go("/settings")}
            >
              Settings
            </Popover.Close>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Whether all that a family needs its owner for stands on a card above the list already. */
const isOnlyOnCard = (node: AgentNode, onCards: ReadonlySet<string>): boolean =>
  node.children.length === 0 && node.agent.needsYou === "approval" && onCards.has(node.agent.id);

const projectKey = (id: string | undefined) => id ?? "none";

/**
 * The projects agents are in: pressing one shows only its agents and brings it to the start of the row, and a + dragged
 * onto it starts one there.
 */
function Projects({
  projects,
  picked,
  onPick,
}: {
  projects: ReadonlyArray<InProject>;
  picked: InProject | undefined;
  onPick: (project: { id: string | undefined } | undefined) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [order, setOrder] = useState<ReadonlyArray<string>>([]);
  const stabilized = hovered || picked !== undefined;
  const displayed = useMemo(() => {
    if (!stabilized || order.length === 0) {
      return projects;
    }
    const byKey = new Map(projects.map((item) => [projectKey(item.id), item]));
    const kept = order.flatMap((key) => {
      const found = byKey.get(key);
      if (found === undefined) {
        return [];
      }
      byKey.delete(key);
      return [found];
    });
    return [...kept, ...byKey.values()];
  }, [projects, stabilized, order]);
  const row = useRef<HTMLDivElement>(null);
  const glide = useRef<RowGlide>(undefined);
  useEffect(() => {
    if (row.current === null) {
      return undefined;
    }
    const gliding = glidesUnderFinger(row.current);
    glide.current = gliding;
    return gliding.stop;
  }, []);
  const pickedKey = picked && projectKey(picked.id);
  useEffect(() => {
    const button = row.current?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    glide.current?.keepAtStart(pickedKey === undefined ? undefined : (button ?? undefined));
  }, [pickedKey]);
  const freezeOrder = () => setOrder(displayed.map(({ id }) => projectKey(id)));
  return (
    <div
      ref={row}
      className="filters"
      role="group"
      aria-label="Projects"
      onPointerEnter={() => {
        freezeOrder();
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      {displayed.map(({ id, name }) => {
        const isPicked = picked !== undefined && picked.id === id;
        return (
          <button
            key={projectKey(id)}
            type="button"
            data-new={newIn(id)}
            aria-pressed={isPicked}
            onClick={() => {
              if (!isPicked) {
                freezeOrder();
              }
              onPick(isPicked ? undefined : { id });
            }}
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Swipes on the list's rows: to the left for a row's buttons, to the right to mark it read or unread. One row at a
 * time; a press anywhere else puts it back.
 */
function useRowSwipes(agents: ReadonlyArray<AgentRow>, refresh: () => Promise<void>) {
  const archive = useAskArchive(refresh);
  const bringBack = useBringBack(agents);
  const scroller = useRef<HTMLDivElement>(null);
  const [swiped, setSwiped] = useState<Swiped>();
  const narrow = useNarrow();
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (wasNarrow !== narrow) {
    setWasNarrow(narrow);
    setSwiped(undefined);
  }
  const [changes, setChanges] = useState<ReadonlyMap<string, Problem | "pending">>(new Map());
  const closedAt = useRef(0);
  const latest = useRef({ agents, swiped });
  useEffect(() => {
    latest.current = { agents, swiped };
  }, [agents, swiped]);

  const news = useMemo(() => {
    const found = new Map<string, AgentRow>();
    const first = (node: AgentNode): AgentRow | undefined => {
      const below = node.children.map(first).find((one) => one !== undefined);
      if (below !== undefined) {
        found.set(node.agent.id, below);
      }
      return node.agent.unread === true && node.agent.access === undefined ? node.agent : below;
    };
    treeOf(agents.filter((one) => one.archivedAt === undefined)).forEach(first);
    return found;
  }, [agents]);
  const context = useMemo(() => {
    const act = (id: string, one: RowAct) => {
      setSwiped(undefined);
      if (changes.get(id) === "pending") {
        return;
      }
      if ("ask" in one) {
        one.ask();
        return;
      }
      setChanges((previous) => new Map(previous).set(id, "pending"));
      void one
        .run()
        .then(refresh)
        .then(
          () => {
            setChanges((previous) => {
              const next = new Map(previous);
              next.delete(id);
              return next;
            });
          },
          (error: unknown) => setChanges((previous) => new Map(previous).set(id, problemOf(error))),
        );
    };
    const actsOf = (agent: AgentRow): Array<RowAct> =>
      agent.access !== undefined || isStarting(agent.id)
        ? []
        : [
            ...(agent.archivedAt !== undefined || ancestorsOf(agents, agent.id).length > 0
              ? []
              : isPutOffIn(agents, agent)
                ? [{ name: "later", label: "Show", run: () => bringBack.show(agent.id) }]
                : [{ name: "later", label: "Later", ask: () => askLater(agent) }]),
            agent.pinned === true
              ? { name: "pin", label: "Unpin", run: () => api.pin(agent.id, false) }
              : { name: "pin", label: "Pin", run: () => api.pin(agent.id, true) },
            ...(agent.archivedAt !== undefined
              ? [{ name: "archive", label: "Restore", run: () => bringBack.restore(agent.id) }]
              : [
                  {
                    name: "archive",
                    label: "Archive",
                    ask: () => archive([archivePlan(agents, agent)]),
                  },
                ]),
          ];
    const markOf = (agent: AgentRow): RowAct | undefined => {
      if (agent.access !== undefined || agent.archivedAt !== undefined) {
        return undefined;
      }
      const target = agent.unread === true ? agent : news.get(agent.id);
      if (target === undefined) {
        return agent.status === "running" || agent.saidThrough === undefined
          ? undefined
          : { name: "mark", label: "Unread", run: () => api.seen(agent.id, 0) };
      }
      const through = target.saidThrough;
      return through === undefined
        ? undefined
        : { name: "mark", label: "Read", run: () => api.seen(target.id, through) };
    };
    const justClosed = () => Date.now() - closedAt.current < CLOSED_MS;
    return { swiped, actsOf, markOf, act, justClosed, changes };
  }, [agents, swiped, changes, refresh, archive, bringBack, news]);
  const latestContext = useRef(context);
  useEffect(() => {
    latestContext.current = context;
  }, [context]);

  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return undefined;
    }
    const agentOf = (link: HTMLElement) =>
      latest.current.agents.find((agent) => agent.id === link.dataset["agent"]);
    const startOf = (link: HTMLElement) => {
      const open = latest.current.swiped;
      const agent = agentOf(link);
      return open?.isOpen === true && open.id === agent?.id && agent !== undefined
        ? -ACT_WIDTH * latestContext.current.actsOf(agent).length
        : 0;
    };
    return followSwipes<HTMLElement>(element, {
      edge: EDGE,
      sideways: SIDEWAYS,
      start: (target) =>
        target.closest(".behind") === null
          ? (target.closest(".row")?.querySelector<HTMLElement>("a[data-agent]") ?? undefined)
          : undefined,
      goes: (link, by) => {
        const agent = agentOf(link);
        return (
          agent !== undefined &&
          latestContext.current.changes.get(agent.id) !== "pending" &&
          (by < 0
            ? latestContext.current.actsOf(agent).length > 0
            : startOf(link) < 0 || latestContext.current.markOf(agent) !== undefined)
        );
      },
      move: (link, by) => {
        const agent = agentOf(link);
        if (agent === undefined) {
          return;
        }
        const from = startOf(link);
        if (latest.current.swiped?.id !== agent.id) {
          setSwiped({ id: agent.id, isOpen: false });
        }
        const most = -ACT_WIDTH * latestContext.current.actsOf(agent).length;
        const least = latestContext.current.markOf(agent) === undefined ? 0 : ACT_WIDTH * 1.5;
        link.closest(".row")?.toggleAttribute("data-readied", from + by >= ACT_WIDTH && least > 0);
        link.style.transition = "none";
        link.style.translate = `${Math.min(Math.max(from + by, most * 1.2), least)}px 0`;
      },
      end: (link, by, speed) => {
        const agent = agentOf(link);
        const at = startOf(link) + by;
        link.closest(".row")?.removeAttribute("data-readied");
        link.style.transition = "";
        link.style.translate = "";
        if (agent === undefined) {
          setSwiped(undefined);
          return;
        }
        const { actsOf, markOf, act } = latestContext.current;
        const mark = markOf(agent);
        if (at >= ACT_WIDTH && mark !== undefined) {
          act(agent.id, mark);
        } else if (
          actsOf(agent).length > 0 &&
          (at < (-ACT_WIDTH * actsOf(agent).length) / 2 || (speed < -FLICK && by < 0))
        ) {
          setSwiped({ id: agent.id, isOpen: true });
        } else {
          setSwiped(undefined);
        }
      },
    });
  }, []);

  const isOpen = swiped?.isOpen === true;
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const close = ({ clientX, clientY }: PointerEvent) => {
      const pressed = document.elementFromPoint(clientX, clientY);
      if (pressed === null || pressed.closest(".behind") === null) {
        closedAt.current = Date.now();
        setSwiped(undefined);
      }
    };
    document.addEventListener("pointerdown", close, { capture: true });
    return () => document.removeEventListener("pointerdown", close, { capture: true });
  }, [isOpen]);

  return { scroller, context, narrow };
}

/** What a swipe offers, under a mouse. */
function Under({ agent }: { agent: AgentRow }) {
  const { actsOf, markOf: marked, act } = useContext(SwipedContext);
  const mark = marked(agent);
  const acts = [...(mark === undefined ? [] : [mark]), ...actsOf(agent)];
  return acts.length === 0 ? null : (
    <div className="under-mouse">
      {acts.map((one) => (
        <button
          key={one.label}
          type="button"
          className="icon"
          aria-label={`${one.label}: ${agent.name}`}
          title={one.label}
          onClick={() => act(agent.id, one)}
        >
          <ActIcon act={one} />
        </button>
      ))}
    </div>
  );
}

function ActIcon({ act: { name, label } }: { act: RowAct }) {
  switch (name) {
    case "mark":
      return label === "Unread" ? <MarkChatUnreadIcon /> : <DoneIcon />;
    case "later":
      return label === "Later" ? <SnoozeIcon /> : <VisibilityIcon />;
    case "pin":
      return label === "Pin" ? <KeepIcon /> : <KeepOffIcon />;
    default:
      return label === "Archive" ? <ArchiveIcon /> : <UnarchiveIcon />;
  }
}

/** What shows behind a row that a finger moves aside. */
function Behind({ agent }: { agent: AgentRow }) {
  const { actsOf, markOf, act } = useContext(SwipedContext);
  const mark = markOf(agent);
  return (
    <div className="behind">
      <span className="mark">{mark?.label}</span>
      {actsOf(agent).map((one) => (
        <button
          key={one.label}
          ref={ticks}
          type="button"
          data-kind={one.name}
          onClick={() => act(agent.id, one)}
        >
          {one.label}
        </button>
      ))}
    </div>
  );
}

/** Which groups are folded, as last left on this device. */
function useFolds(): [ReadonlySet<SectionName>, (id: SectionName) => void] {
  const [folded, setFolded] = useState<ReadonlySet<SectionName>>(() => {
    const initial = new Set<SectionName>();
    for (const { name } of SECTIONS) {
      if (name === "needsYou") {
        continue;
      }
      const kept = localStorage.getItem(`folded/${markOf(name)}`);
      if (kept === null ? FOLDED.has(name) : kept === "true") {
        initial.add(name);
      }
    }
    return initial;
  });
  const toggle = useCallback((id: SectionName) => {
    setFolded((previous) => {
      const next = new Set(previous);
      const isFolded = !next.has(id);
      if (isFolded) {
        next.add(id);
      } else {
        next.delete(id);
      }
      localStorage.setItem(`folded/${markOf(id)}`, String(isFolded));
      return next;
    });
  }, []);
  return [folded, toggle];
}

function Group({
  id,
  heading,
  agents,
  nodes,
  resting,
  selected,
  now,
  folded,
  onToggle,
  onLayoutChange,
  refresh,
  cards,
  onCards,
}: {
  id: SectionName;
  heading: string;
  agents: ReadonlyArray<AgentRow>;
  /** Approvals to decide on, before the agents. */
  cards: ReactNode;
  /** The agents that those are from. */
  onCards: ReadonlySet<string>;
  nodes: ReadonlyArray<AgentNode>;
  resting: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  now: number;
  folded: boolean;
  onToggle: () => void;
  onLayoutChange: () => void;
  refresh: () => Promise<void>;
}) {
  return (
    <div className="group" data-section={id}>
      <div className="head" data-flip-id={`head:${id}`} data-flip-section={id}>
        <h2>
          <button type="button" aria-expanded={!folded} onClick={onToggle}>
            {heading}
            <span className="count">{nodes.length + resting.length}</span>
            <ChevronIcon />
            {folded && id !== "later" && (
              <span className="marks">
                <Marks nodes={nodes} now={now} />
              </span>
            )}
          </button>
        </h2>
        {id === "done" && (
          <Sweep agents={agents} nodes={[...nodes, ...resting]} refresh={refresh} />
        )}
      </div>
      {!folded && cards}
      {!folded && (
        <Rows
          section={id}
          nodes={nodes.filter((node) => !isOnlyOnCard(node, onCards))}
          selected={selected}
          now={now}
          onLayoutChange={onLayoutChange}
          refresh={refresh}
          isAway={id === "later"}
        />
      )}
      {!folded && resting.length > 0 && (
        <Resting
          id={id}
          nodes={resting}
          selected={selected}
          now={now}
          onLayoutChange={onLayoutChange}
          refresh={refresh}
        />
      )}
    </div>
  );
}

/** Archives every finished agent in the section, with a moment to take it back. */
function Sweep({
  agents,
  nodes,
  refresh,
}: {
  agents: ReadonlyArray<AgentRow>;
  nodes: ReadonlyArray<AgentNode>;
  refresh: () => Promise<void>;
}) {
  const archive = useAskArchive(refresh);
  const archivable = nodes.flatMap((node) =>
    canArchive(agents, node.agent.id) ? [node.agent] : [],
  );
  return archivable.length === 0 ? null : (
    <button
      type="button"
      className="sweep"
      onClick={() => archive(archivable.map((one) => archivePlan(agents, one)))}
    >
      Archive all
    </button>
  );
}

/** What has been quiet in a section, behind one line. */
function useExpansion(key: string, selected: string | undefined, inside: ReadonlyArray<AgentRow>) {
  const [expanded, setExpanded] = useState(() => localStorage.getItem(key) === "open");
  const [closedOn, setClosedOn] = useState<string>();
  if (closedOn !== undefined && closedOn !== selected) {
    setClosedOn(undefined);
  }
  const shows = expanded || (closedOn !== selected && inside.some((one) => one.id === selected));
  return {
    shows,
    toggle: () => {
      setExpanded(!shows);
      setClosedOn(shows ? selected : undefined);
      localStorage.setItem(key, shows ? "closed" : "open");
    },
  };
}

function Resting({
  id,
  nodes,
  selected,
  now,
  onLayoutChange,
  refresh,
}: {
  id: SectionName;
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  now: number;
  onLayoutChange: () => void;
  refresh: () => Promise<void>;
}) {
  const key = `resting/${markOf(id)}`;
  const { shows, toggle } = useExpansion(key, selected, nodes.flatMap(familyOf));
  return (
    <>
      <div className="resting" data-flip-id={`resting:${id}`} data-flip-section={id}>
        <button
          type="button"
          aria-expanded={shows}
          onClick={() => {
            toggle();
            onLayoutChange();
          }}
        >
          {nodes.length} quiet for days
          <ChevronIcon />
        </button>
      </div>
      {shows && (
        <Rows
          section={id}
          nodes={nodes}
          selected={selected}
          now={now}
          onLayoutChange={onLayoutChange}
          refresh={refresh}
        />
      )}
    </>
  );
}

type ShownMark = Mark | "missed";

const MARK_WORDS: Record<Exclude<ShownMark, "none">, string> = {
  needsYou: "needs you",
  failed: "failed",
  missed: "missed a scheduled run",
  working: "working",
  retrying: "held up by its model, tries again by itself",
  unread: "unread",
  waiting: "waiting, goes on by itself",
  done: "done",
};

/** The mark of a family, where what needs its owner comes first. */
function markIn(node: AgentNode, now: number): ShownMark {
  const mark = signOf(node);
  return mark !== "needsYou" && mark !== "failed" && needsOwner(node, now) ? "missed" : mark;
}

/** The mark of a family; an unread one that goes on by itself shows both. */
export function NodeSign({ node, now }: { node: AgentNode; now: number }) {
  const mark = markIn(node, now);
  return <MarkSign mark={mark} goesOn={mark === "unread" && isAwaiting(node)} />;
}

export function MarkSign({ mark, goesOn = false }: { mark: ShownMark; goesOn?: boolean }) {
  return mark === "none" ? (
    <span className="sign" />
  ) : (
    <span
      className="sign"
      data-mark={mark}
      role="img"
      aria-label={goesOn ? `${MARK_WORDS[mark]}, ${MARK_WORDS.waiting}` : MARK_WORDS[mark]}
    >
      {mark === "done" && <DoneIcon />}
      {mark === "working" && <BusyCloud />}
    </span>
  );
}

/** The marks among `nodes` that a folded group would otherwise hide. */
export function Marks({ nodes, now }: { nodes: ReadonlyArray<AgentNode>; now: number }) {
  const marks = new Set(nodes.map((node) => markIn(node, now)));
  return (
    ["needsYou", "failed", "missed", "working", "retrying", "unread", "waiting"] as const
  ).flatMap((mark) => (marks.has(mark) ? [<MarkSign key={mark} mark={mark} />] : []));
}

/** The section of the agent on screen, as it was when it was opened, cleared once it moves out of it. */
function useKept(
  agents: ReadonlyArray<AgentRow> | undefined,
  selected: string | undefined,
): Kept | undefined {
  const [kept, setKept] = useState<{ of: string | undefined; at: Kept | undefined }>();
  if (agents !== undefined && (kept === undefined || kept.of !== selected)) {
    const at = selected === undefined ? undefined : keep(agents, selected);
    setKept({ of: selected, at });
    return at;
  }
  if (
    agents !== undefined &&
    selected !== undefined &&
    kept?.of === selected &&
    kept.at !== undefined
  ) {
    const current = keep(agents, selected);
    if (
      current !== undefined &&
      current.section !== kept.at.section &&
      !keepsSection(kept.at, selected, current.section)
    ) {
      setKept({ of: selected, at: undefined });
      return undefined;
    }
  }
  return kept?.of === selected ? kept?.at : undefined;
}

export function useSections(agents: ReadonlyArray<AgentRow> | undefined, kept: Kept | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const sections = useMemo(() => sectionsOf(agents ?? [], now, kept), [agents, now, kept]);
  return { sections, now };
}

/** How many agents `node`'s agent started: opens a row for each. */
function Started({
  below,
  isOpen,
  onToggle,
}: {
  below: ReadonlyArray<AgentRow>;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const words = startedWords(below);
  return (
    <button
      type="button"
      className="started"
      aria-expanded={isOpen}
      aria-label={words}
      title={words}
      onClick={onToggle}
    >
      {below.length}
      <ChevronIcon />
    </button>
  );
}

type RowsOf = {
  section: SectionName;
  selected: string | undefined;
  now: number;
  onLayoutChange: () => void;
  refresh: () => Promise<void>;
  /** Under the agent that started them. */
  isBelow?: boolean;
  /** Out of sight until a time, which stands where the others say how long ago they did something. */
  isAway?: boolean;
};

function Rows({ nodes, ...of }: RowsOf & { nodes: ReadonlyArray<AgentNode> }) {
  return (
    <ul>
      {nodes.map((node) => (
        <Item key={rowIdOf(node.agent.id)} node={node} {...of} />
      ))}
    </ul>
  );
}

/** An agent's row, and those of the agents it started once they are asked for or one of them is open. */
function Item({ node, isBelow = false, isAway = false, ...of }: RowsOf & { node: AgentNode }) {
  const { agent, children } = node;
  const { section, selected, now, onLayoutChange } = of;
  const { swiped, actsOf, justClosed, changes } = useContext(SwipedContext);
  const change = changes.get(agent.id);
  const warm = isStarting(agent.id) ? undefined : () => warmStream(agent.id);
  const key = `started/${markOf(agent.id)}`;
  const below = children.flatMap(familyOf);
  const inPlay = below.filter(isInPlay);
  const live = children.filter((child) => familyOf(child).some(isInPlay));
  const finished = children.filter((child) => !live.includes(child));
  const { shows: expanded, toggle } = useExpansion(key, selected, below);
  const shows = expanded && (inPlay.length > 0 || below.some((row) => row.id === selected));
  return (
    <li
      data-flip-id={isBelow ? undefined : `agent:${rowIdOf(agent.id)}`}
      data-flip-section={isBelow ? undefined : section}
      data-flip-mark={isBelow ? undefined : signOf(node)}
    >
      <div
        className="row"
        aria-busy={change === "pending" || undefined}
        data-open={swiped?.id === agent.id && swiped.isOpen ? "" : undefined}
        data-acts={actsOf(agent).length}
      >
        {swiped?.id === agent.id && <Behind agent={agent} />}
        <a
          href={`/a/${agent.id}`}
          data-agent={agent.id}
          aria-current={agent.id === selected ? "page" : undefined}
          onPointerDown={warm}
          onPointerEnter={warm}
          onClick={(event) => {
            if (justClosed()) {
              event.preventDefault();
            } else if (!event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              go(`/a/${agent.id}`, selected !== undefined && window.innerWidth >= 860);
            }
          }}
        >
          <Row node={node} now={now} isBelow={isBelow} isAway={isAway} />
        </a>
        {inPlay.length > 0 && (
          <Started
            below={inPlay}
            isOpen={shows}
            onToggle={() => {
              if (justClosed()) {
                return;
              }
              toggle();
              onLayoutChange();
            }}
          />
        )}
        {change !== "pending" && <Under agent={agent} />}
      </div>
      {change !== "pending" && <Notice problem={change} />}
      {shows && live.length > 0 && <Rows {...of} nodes={live.toSorted(childOrder)} isBelow />}
      {shows && finished.length > 0 && <Finished {...of} parent={agent.id} nodes={finished} />}
    </li>
  );
}

/** The agents of a family that are over, behind one line. */
function Finished({
  nodes,
  parent,
  ...of
}: RowsOf & { nodes: ReadonlyArray<AgentNode>; parent: string }) {
  const all = nodes.flatMap(familyOf);
  const { shows, toggle } = useExpansion(`finished/${markOf(parent)}`, of.selected, all);
  return (
    <>
      <div className="resting below">
        <button
          type="button"
          aria-expanded={shows}
          onClick={() => {
            toggle();
            of.onLayoutChange();
          }}
        >
          {all.length} finished
          <ChevronIcon />
        </button>
      </div>
      {shows && <Rows {...of} nodes={nodes} isBelow />}
    </>
  );
}

/** One agent in a line, and below it what it needs its owner for. */
function Row({
  node,
  now,
  isBelow,
  isAway,
}: {
  node: AgentNode;
  now: number;
  isBelow: boolean;
  isAway: boolean;
}) {
  const { agent } = node;
  const waits = useStartWaits(agent.id);
  const workspace = useWorkspace();
  const whose = agent.access === undefined ? undefined : nameIn(workspace, agent.owner);
  const { state } = moveOf(agent);
  const asker =
    agent.needsYou === undefined
      ? familyOf(node).find(({ needsYou }) => needsYou !== undefined)
      : undefined;
  const needs = (asker ?? agent).needsYou;
  const missed = isAway || needs !== undefined ? undefined : missedIn(node, now);
  const said =
    missed !== undefined
      ? [missedWords(missed, agent, now)]
      : asker === undefined
        ? lineOf(agent)
        : [`${asker.name}: ${lineOf(asker).join(" · ")}`];
  const isOver = state === "done" || state === "waiting";
  const landed = isOver && missed === undefined ? landedOf(landingsOf(familyOf(node))) : undefined;
  const comesBack = !isAway && agent.later !== undefined && isBack(agent, familyOf(node), now);
  const due = isAway ? dueOf(node) : undefined;
  const kind = isAway
    ? undefined
    : missed !== undefined
      ? "missed"
      : agent.retry === undefined
        ? needs
        : "retry";
  const news =
    isAway || kind !== undefined || agent.unread === true
      ? undefined
      : familyOf(node).find(({ unread }) => unread === true);
  const parts = [
    ...(waits === undefined ? [] : [waits.why]),
    ...(news === undefined ? [] : [`New from ${news.name}`]),
    ...(comesBack ? ["Back, as you asked"] : []),
    ...said,
  ];
  const says = kind !== undefined || comesBack || news !== undefined || waits !== undefined;
  const title = [agent.name, agent.project?.name, whose, landed?.label, ...parts]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <span className="name" data-unread={!isAway && (comesBack || agent.unread)} title={title}>
        {agent.name}
      </span>
      {whose !== undefined && (
        <span className="whose">
          <span>{whose}</span>
        </span>
      )}
      {isAway ? (
        <span className="state">
          <time>{due === undefined ? "when new" : dueWords(due, now)}</time>
        </span>
      ) : waits !== undefined ? (
        <span className="state quiet">Waiting</span>
      ) : isStarting(agent.id) && !isSpoken(agent.id) ? (
        <span className="state quiet">Sending…</span>
      ) : (
        <NodeSign node={node} now={now} />
      )}
      {says && (
        <span className="line" data-kind={kind}>
          {(news === undefined ? parts : parts.slice(0, 1)).join(" · ")}
        </span>
      )}
    </>
  );
}

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Which run a family's row says was missed, and by whom when that is not the row's own agent. */
function missedWords(
  { agent, schedule }: NonNullable<ReturnType<typeof missedIn>>,
  shown: AgentRow,
  now: number,
): string {
  const receipt = receiptOf(schedule, now) ?? "missed a run";
  return agent.id === shown.id ? capital(receipt) : `${agent.name}: ${receipt}`;
}

/** What a row says of its agent, the most telling first. */
export function lineOf(agent: AgentRow): Array<string> {
  const { activity, retry } = agent;
  const { state, about } = moveOf(agent);
  if (retry !== undefined) {
    return [`${retry.why}, tries again at ${time.format(retry.at)}`];
  }
  const said = activity === undefined ? [] : [activity];
  if (about === undefined) {
    return state === "failed" ? ["Failed"] : said;
  }
  if (state === "failed") {
    return [`Failed: ${about}`];
  }
  if (about === activity) {
    return said;
  }
  if (state === "standing") {
    const now = Date.now();
    const run = toldRun(agent.schedules ?? [], now);
    const words = run && runWords(run, now);
    return [capital(about), ...(words === undefined ? said : [words])];
  }
  return state === "waiting" ? [capital(about), ...said] : [capital(about)];
}
