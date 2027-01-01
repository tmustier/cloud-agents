import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { AccountTreeIcon } from "@earendil-works/elanor-icons-react/account-tree";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";
import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { KeepOffIcon } from "@earendil-works/elanor-icons-react/keep-off";
import { MarkChatUnreadIcon } from "@earendil-works/elanor-icons-react/mark-chat-unread";
import { SnoozeIcon } from "@earendil-works/elanor-icons-react/snooze";
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CSSProperties, Ref, RefObject } from "react";
import { isAwaiting, signOf } from "../clients/pi-roam/shared/agent-groups.ts";
import type { Mark } from "../clients/pi-roam/shared/agent-groups.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/shared/agent-landing.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import {
  currentHead,
  canArchive,
  familyOf,
  isInPlay,
  currentTrees,
} from "../clients/pi-roam/shared/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isBack } from "../clients/pi-roam/shared/later.ts";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move.ts";
import { missedIn, needsOwner } from "../clients/pi-roam/shared/needs-owner.ts";
import { receiptOf, runWords, toldRun } from "../clients/pi-roam/shared/schedule-label.ts";
import { askLine, askView } from "../src/ask-view.ts";
import { useListWrites } from "./list-writes.ts";
import type { Models } from "./api.ts";
import { NappingCloud, BusyCloud, PosingCloud, SunnyCloud, useAllClear } from "./cloud.tsx";
import type { Pose } from "./cloud.tsx";
import { ConnectModelCard } from "./connect-model-card.tsx";
import { archivePlan, archivePlans } from "./archive.ts";
import { agentsById } from "./agent-mentions.tsx";
import type { Approvals } from "./approvals.tsx";
import { useChatsAhead } from "./chats-ahead.ts";
import { markOf } from "./device.ts";
import { ticks } from "./haptics.ts";
import { HoldNew } from "./hold-new.tsx";
import { PICK_UP_MS, picksUp, useRowOrder } from "./pin-drag.ts";
import { useJustSent, useWordsSent } from "./just-sent.ts";
import type { Saying } from "./just-sent.ts";
import { Answers, ChangeSent } from "./just-sent-view.tsx";
import { callOf } from "./call-key.ts";
import { useHeld } from "./held.tsx";
import { dayOf } from "./days.ts";
import { useDragNew } from "./drag-new.ts";
import { go, isNarrow, newIn, useNarrow, useReducedMotion } from "./hooks.ts";
import { PulledCloud, TuggingCloud } from "./pulled-cloud.tsx";
import { ChevronIcon, DoneIcon, NewIcon, SearchIcon } from "./icons.tsx";
import { warmStream } from "./kept.ts";
import { useAskArchive, askLater } from "./later-dialog.tsx";
import { FlipScope, InteractionGate } from "./list-motion.ts";
import type { AgentMeta } from "./list-motion.ts";
import { Notice } from "./notice.tsx";
import { NotificationsOffer } from "./notifications.tsx";
import { AppLinks, CloudButton, MenuMoodContext, PlaceLinks } from "./menu.tsx";
import type { MenuCounts } from "./menu.tsx";
import { openSearch, SearchTrigger } from "./palette.tsx";
import { isOwnWork, lookWords } from "./scheduled.ts";
import { glidesUnderFinger } from "./row-glide.ts";
import type { RowGlide } from "./row-glide.ts";
import {
  inProject,
  isInMiddle,
  isRowUnread,
  isWorkBelow,
  keep,
  keepsSection,
  lastNews,
  projectsIn,
  SECTIONS,
  sectionsOf,
} from "./sections.ts";
import type { InProject, Kept, SectionName } from "./sections.ts";
import { childOrder, FEW, startedPath, startedWords } from "./started.ts";
import { isSpoken, isStarting, rowIdOf, useStartWaits } from "./starting.ts";
import { elementOf, followSwipes, rowClosed } from "./swipe.ts";
import { nameIn, useWorkspace } from "./workspace.ts";

const FOLDED: ReadonlySet<string> = new Set(["done"]);

// agent-default (not a user rule): 2026-12-26 — how wide each button behind a swiped row is.
const ACT_WIDTH = 64;
// agent-default (not a user rule): 2026-12-26 — pixels per millisecond from which a short swipe opens a row.
const FLICK = 0.5;
// agent-default (not a user rule): 2026-12-26 — the screen's edges belong to the browser's own way back and forward.
const EDGE = 24;
// agent-default (not a user rule): 2026-12-26 — how much more sideways than up or down a row's swipe has to start.
const SIDEWAYS = 1.5;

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
  changes: ReadonlyMap<string, Problem | "pending">;
  act: (id: string, act: RowAct) => void;
}>({
  swiped: undefined,
  actsOf: () => [],
  changes: new Map(),
  act: () => {},
});

/** Whether the list shows one project only, which its rows then needn't name. */
const OneProjectContext = createContext(false);

// agent-default (not a user rule): 2026-12-30 — the widths, in percent, of the names that stand in for agents until they are read.
const COVER_ROWS = [46, 58, 38, 64, 52, 42, 60];

/** The call each agent asks its owner to allow, as a question, or else what they just decided about it. */
const CallsContext = createContext<ReadonlyMap<string, string>>(new Map());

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
  readonly opened: ReadonlySet<string>;
};

const sameListData = (a: ListData, b: ListData) =>
  a.agents === b.agents && a.approvals === b.approvals && a.opened === b.opened;

function useDeferredListData(
  agents: ReadonlyArray<AgentRow> | undefined,
  approvals: Approvals,
  opened: ReadonlySet<string>,
  scroller: RefObject<HTMLDivElement | null>,
  isSwiping: boolean,
): ListData {
  const incoming = useMemo(() => ({ agents, approvals, opened }), [agents, approvals, opened]);
  const [gate] = useState(() => new InteractionGate<ListData>(incoming, sameListData));
  useLayoutEffect(() => {
    gate.receive(incoming);
  }, [gate, incoming]);
  useEffect(() => {
    gate.setSwiping(isSwiping);
    if (isSwiping) {
      gate.setPressed(false);
    }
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
    const clicked = () => {
      // Chrome hit-tests a tap again for the click after pointerup. Keep the row under it until then.
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = setTimeout(release);
      }
    };
    element.addEventListener("pointerdown", down);
    window.addEventListener("click", clicked, true);
    window.addEventListener("pointercancel", release);
    return () => {
      clearTimeout(timer);
      element.removeEventListener("pointerdown", down);
      window.removeEventListener("click", clicked, true);
      window.removeEventListener("pointercancel", release);
    };
  }, [gate, scroller]);
  return useSyncExternalStore(gate.subscribe, () => gate.showing(incoming));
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

function List({
  agents: incomingAgents,
  approvals: incomingApprovals,
  models,
  problem,
  selected,
  opened: incomingOpened,
  isInSight,
  counts,
  now,
  current,
  onMenu,
  refresh,
}: {
  agents: ReadonlyArray<AgentRow> | undefined;
  approvals: Approvals;
  models: Models | undefined;
  problem: Problem | undefined;
  selected: string | undefined;
  opened: ReadonlySet<string>;
  /** Whether nothing lies over it, as a chat does on a phone. */
  isInSight: boolean;
  counts: MenuCounts;
  now: number;
  current: ReturnType<typeof sectionsOf>;
  onMenu: () => void;
  refresh: () => Promise<void>;
}) {
  const mouse = useSyncExternalStore(listenMouse, () => fine.matches);
  const reducedMotion = useReducedMotion();
  const swipes = useRowSwipes(incomingAgents ?? []);
  const isSwiping = swipes.context.swiped !== undefined && !swipes.context.swiped.isOpen;
  const { agents, approvals, opened } = useDeferredListData(
    incomingAgents,
    incomingApprovals,
    incomingOpened,
    swipes.scroller,
    isSwiping,
  );
  const saying = useJustSent();
  const words = useWordsSent(saying);
  const kept = useKept(agents, selected);
  const sections = useMemo(
    () =>
      agents === incomingAgents && kept === undefined && words.size === 0 && opened.size === 0
        ? current
        : sectionsOf(agents ?? [], now, kept, words, opened),
    [agents, incomingAgents, current, now, kept, words, opened],
  );
  const [folds, toggleFold] = useFolds();
  const [layoutVersion, setLayoutVersion] = useState(0);
  const bumpLayout = useCallback(() => setLayoutVersion((version) => version + 1), []);
  const projects = useMemo(() => projectsIn(sections), [sections]);
  const [picked, setPicked] = useState<{ id: string | undefined }>();
  const project = picked && projects.find(({ id }) => id === picked.id);
  if (picked !== undefined && (project === undefined || projects.length < 2)) {
    setPicked(undefined);
  }
  const { presses } = useHeld();
  const calls = useMemo(() => {
    const all = approvals.waiting.map((one) => {
      const view = askView(one.tool, one.arguments, one.draft);
      return {
        agentId: one.agentId,
        title: view.title,
        line: askLine(view),
        said: presses.get(callOf(one))?.said,
      };
    });
    return new Map([
      ...all.flatMap(({ agentId, title, said }) =>
        said === undefined ? [] : [[agentId, `${said} · ${title.replace(/\?$/, "")}`] as const],
      ),
      ...all.flatMap(({ agentId, line, said }) =>
        said === undefined ? [[agentId, line] as const] : [],
      ),
    ]);
  }, [approvals.waiting, presses]);
  const shown = useMemo(() => {
    if (project === undefined) {
      return sections;
    }
    const isShown = (node: AgentNode) => inProject(node, project.id);
    return sections.flatMap(({ nodes, resting, ...section }) => {
      const inIt = { nodes: nodes.filter(isShown), resting: resting.filter(isShown) };
      return inIt.nodes.length + inIt.resting.length === 0 ? [] : [{ ...section, ...inIt }];
    });
  }, [sections, project]);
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
  useChatsAhead(isInSight ? agents : undefined, selected, swipes.scroller);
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
  const asking = sections
    .filter(({ name }) => name === "pinned" || name === "needsYou")
    .flatMap(({ nodes }) => nodes)
    .filter((node) => needsOwner(node, now)).length;
  const isAllClear = useAllClear(agents === undefined ? undefined : asking, isInSight);
  const isAnyWorking = agents?.some(
    ({ status, access, archivedAt }) =>
      status === "running" && access === undefined && archivedAt === undefined,
  );
  const mood = useContext(MenuMoodContext);
  const hasFilters = projects.length > 1;
  const filters = (
    <Projects projects={projects} picked={project} hasAll={swipes.narrow} onPick={setPicked} />
  );
  return (
    <section className="list" aria-label="Agents">
      <header className="bar">
        <h1 className="sr-only">Agents</h1>
        <CloudButton needs={counts.focus} isShown={isInSight} hops={isAllClear} onPress={onMenu} />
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
      {!swipes.narrow && <PlaceLinks counts={counts} />}
      <PulledCloud scroller={swipes.scroller} mood={swipes.narrow ? mood : "open"} />
      <div className="scroll" ref={swipes.scroller}>
        {!swipes.narrow && hasFilters && filters}
        {(problem ?? approvals.problem) !== undefined && (
          <div className="list-problem" ref={keepRowsInView}>
            <Notice problem={problem ?? approvals.problem} />
          </div>
        )}
        <NotificationsOffer />
        {agents === undefined && problem === undefined && (
          <div className="list-cover" role="status" aria-label="Loading your agents…">
            {COVER_ROWS.map((width) => (
              <div key={width}>
                <span className="ghost" style={{ inlineSize: `${width}%` }} />
                <span className="ghost" style={{ inlineSize: `${width + 24}%` }} />
              </div>
            ))}
          </div>
        )}
        {saying !== undefined && (
          <Answers saying={saying} agents={agents ?? []} refresh={refresh} />
        )}
        {agents?.length === 0 &&
          (models?.models.length === 0 ? (
            <ConnectModelCard compact={!swipes.narrow} />
          ) : (
            <p className="quiet pad">No agents yet. Start one with +.</p>
          ))}
        <FlipScope
          isInSight={isInSight}
          scroller={swipes.scroller}
          meta={meta}
          sectionCounts={sectionCounts}
          filterKey={filterKey}
          selected={selected === undefined ? undefined : rowIdOf(selected)}
          reducedMotion={reducedMotion}
          layoutVersion={layoutVersion}
        >
          <MouseContext value={!swipes.narrow || mouse}>
            <CallsContext value={calls}>
              <OneProjectContext value={project !== undefined}>
                <WordsContext value={words}>
                  <SwipedContext value={swipes.context}>
                    {shown.map(({ name, heading, nodes, resting }) => (
                      <Group
                        key={name}
                        id={name}
                        heading={heading}
                        saying={saying}
                        agents={agents ?? []}
                        nodes={nodes}
                        resting={resting}
                        selected={selected}
                        now={now}
                        folded={folds.has(name)}
                        onToggle={() => toggleFold(name)}
                        onLayoutChange={bumpLayout}
                        refresh={refresh}
                      />
                    ))}
                  </SwipedContext>
                </WordsContext>
              </OneProjectContext>
            </CallsContext>
          </MouseContext>
        </FlipScope>
        {!swipes.narrow && isAnyWorking !== undefined && !isAllClear && (
          <NappingCloud isAsleep={!isAnyWorking} />
        )}
        <TuggingCloud />
      </div>
      {!swipes.narrow && <AppLinks />}
      {!swipes.narrow && isAllClear && <SunnyCloud />}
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

export const AgentList = deferCovered(
  "threads",
  List,
  (before, next) =>
    !before.isInSight &&
    !next.isInSight &&
    before.selected === next.selected &&
    (before.agents === undefined) === (next.agents === undefined) &&
    before.problem === next.problem,
);

const projectKey = (id: string | undefined) => id ?? "none";

/**
 * The projects agents are in: pressing one shows only its agents and brings it to the start of the row, and a + dragged
 * onto it starts one there.
 */
function Projects({
  projects,
  picked,
  hasAll,
  onPick,
}: {
  projects: ReadonlyArray<InProject>;
  picked: InProject | undefined;
  /** Whether a button for all of them stays in front as the row moves. */
  hasAll: boolean;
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
    const gliding = glidesUnderFinger(row.current, "nearest");
    glide.current = gliding;
    return gliding.stop;
  }, []);
  const pickedKey = picked && projectKey(picked.id);
  useEffect(() => {
    const first = hasAll ? "button" : undefined;
    const start = pickedKey === undefined ? first : 'button[aria-pressed="true"]';
    const button = start && row.current?.querySelector<HTMLElement>(start);
    glide.current?.keepAtStart(button || undefined);
  }, [pickedKey, hasAll]);
  const freezeOrder = () => setOrder(displayed.map(({ id }) => projectKey(id)));
  const buttons = (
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
  return hasAll ? (
    <div className="project-strip">
      <button type="button" aria-pressed={picked === undefined} onClick={() => onPick(undefined)}>
        All
      </button>
      {buttons}
    </div>
  ) : (
    buttons
  );
}

/**
 * Swipes to the left on the list's rows, for a row's buttons. One row at a time; a press anywhere else puts it back. A
 * swipe to the right brings out the menu (`menu.tsx`).
 */
function useRowSwipes(agents: ReadonlyArray<AgentRow>) {
  const writes = useListWrites();
  const archive = useAskArchive();
  const scroller = useRef<HTMLDivElement>(null);
  const [swiped, setSwiped] = useState<Swiped>();
  const narrow = useNarrow();
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (wasNarrow !== narrow) {
    setWasNarrow(narrow);
    setSwiped(undefined);
  }
  const [changes, setChanges] = useState<ReadonlyMap<string, Problem | "pending">>(new Map());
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
    currentTrees(agents).forEach(first);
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
      void one.run().then(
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
    const markOf = (agent: AgentRow): Array<RowAct> => {
      const target = agent.unread === true ? agent : news.get(agent.id);
      if (target === undefined) {
        return agent.status === "running" || agent.saidThrough === undefined
          ? []
          : [{ name: "mark", label: "Unread", run: () => writes.seen(agent.id, 0) }];
      }
      const through = target.saidThrough;
      return through === undefined
        ? []
        : [{ name: "mark", label: "Read", run: () => writes.seen(target.id, through) }];
    };
    const actsOf = (agent: AgentRow): Array<RowAct> =>
      agent.access !== undefined || isStarting(agent.id)
        ? []
        : [
            ...markOf(agent),
            ...(currentHead(agents, agent.id) === undefined
              ? []
              : [{ name: "later", label: "Later", ask: () => askLater(agent) }]),
            agent.pinned === true
              ? { name: "pin", label: "Unpin", run: () => writes.pin(agent.id, false) }
              : { name: "pin", label: "Pin", run: () => writes.pin(agent.id, true) },
            {
              name: "archive",
              label: "Archive",
              ask: () => archive([archivePlan(agents, agent)]),
            },
          ];
    return { swiped, actsOf, act, changes };
  }, [agents, swiped, changes, writes, archive, news]);
  const latestContext = useRef(context);
  useEffect(() => {
    latestContext.current = context;
  }, [context]);

  useEffect(() => {
    const element = scroller.current;
    if (element === null) {
      return undefined;
    }
    const agentOf = (link: HTMLElement) => {
      const id = link.dataset["agent"];
      return id === undefined ? undefined : agentsById(latest.current.agents).get(id);
    };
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
      within: (target) => (picksUp(target) ? PICK_UP_MS : Infinity),
      start: (target) =>
        target.closest(".behind") === null
          ? (target.closest(".row")?.querySelector<HTMLElement>("a[data-agent]") ?? undefined)
          : undefined,
      goes: (link, by) => {
        const agent = agentOf(link);
        return (
          agent !== undefined &&
          latestContext.current.changes.get(agent.id) !== "pending" &&
          (by < 0 ? latestContext.current.actsOf(agent).length > 0 : startOf(link) < 0)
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
        link.style.transition = "none";
        link.style.translate = `${Math.min(Math.max(from + by, most * 1.2), 0)}px 0`;
      },
      end: (link, by, speed) => {
        const agent = agentOf(link);
        const at = startOf(link) + by;
        link.style.transition = "";
        link.style.translate = "";
        if (agent === undefined) {
          setSwiped(undefined);
          return;
        }
        const { actsOf } = latestContext.current;
        if (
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

  useEffect(() => {
    const close = ({ target }: PointerEvent) => {
      rowClosed.byPress =
        latest.current.swiped?.isOpen === true && elementOf(target)?.closest(".behind") === null;
      if (rowClosed.byPress) {
        setSwiped(undefined);
      }
    };
    document.addEventListener("pointerdown", close, { capture: true });
    return () => {
      rowClosed.byPress = false;
      document.removeEventListener("pointerdown", close, { capture: true });
    };
  }, []);

  return { scroller, context, narrow };
}

const actsStyle = (acts: number): CSSProperties & { "--acts": number } => ({ "--acts": acts });

/** What a swipe offers, under a mouse. */
function Under({ agent }: { agent: AgentRow }) {
  const mouse = useContext(MouseContext);
  return mouse ? <MouseActions agent={agent} /> : null;
}

const MouseContext = createContext(false);
const fine = window.matchMedia("(hover: hover) and (pointer: fine)");
const listenMouse = (notify: () => void) => {
  fine.addEventListener("change", notify);
  return () => fine.removeEventListener("change", notify);
};

function MouseActions({ agent }: { agent: AgentRow }) {
  const { actsOf, act } = useContext(SwipedContext);
  const acts = actsOf(agent);
  const latest = useRef({ acts, act });
  useLayoutEffect(() => {
    latest.current = { acts, act };
  });
  const run = useCallback(
    (label: string) => {
      const current = latest.current;
      const action = current.acts.find((one) => one.label === label);
      if (action !== undefined) {
        current.act(agent.id, action);
      }
    },
    [agent.id],
  );
  return acts.length === 0 ? null : (
    <div className="under-mouse">
      {acts.map(({ name, label }) => (
        <MouseAction key={label} agent={agent.name} name={name} label={label} run={run} />
      ))}
    </div>
  );
}

const MouseAction = memo(function MouseAction({
  agent,
  name,
  label,
  run,
}: {
  agent: string;
  name: string;
  label: string;
  run: (label: string) => void;
}) {
  return (
    <button
      type="button"
      className="icon"
      aria-label={`${label}: ${agent}`}
      title={label}
      onClick={() => run(label)}
    >
      <ActIcon act={{ name, label }} />
    </button>
  );
});

function ActIcon({ act: { name, label } }: { act: Pick<RowAct, "name" | "label"> }) {
  switch (name) {
    case "mark":
      return label === "Unread" ? <MarkChatUnreadIcon /> : <DoneIcon />;
    case "later":
      return <SnoozeIcon />;
    case "pin":
      return label === "Pin" ? <KeepIcon /> : <KeepOffIcon />;
    default:
      return <ArchiveIcon />;
  }
}

/** What shows behind a row that a finger moves aside. */
function Behind({ agent }: { agent: AgentRow }) {
  const { actsOf, act } = useContext(SwipedContext);
  return (
    <div className="behind">
      {actsOf(agent).map((one) => (
        <button
          key={one.label}
          ref={ticks}
          type="button"
          data-kind={one.name}
          onClick={() => act(agent.id, one)}
        >
          <ActIcon act={one} />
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
  saying,
  agents,
  nodes,
  resting,
  selected,
  now,
  folded,
  onToggle,
  onLayoutChange,
  refresh,
}: {
  id: SectionName;
  heading: string;
  saying: Saying | undefined;
  agents: ReadonlyArray<AgentRow>;
  nodes: ReadonlyArray<AgentNode>;
  resting: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  now: number;
  folded: boolean;
  onToggle: () => void;
  onLayoutChange: () => void;
  refresh: () => Promise<void>;
}) {
  const Listed = id === "done" ? RowsByDay : Rows;
  const last = nodes.at(-1);
  const writes = useListWrites();
  const orderPins = useCallback(
    (order: ReadonlyArray<string>) => writes.orderPins(order),
    [writes],
  );
  const pins = useRowOrder(nodes, id === "pinned" && !folded, orderPins);
  return (
    <div className="group" data-section={id}>
      <div className="head" data-flip-id={`head:${id}`} data-flip-section={id}>
        <h2>
          <button type="button" aria-expanded={!folded} onClick={onToggle}>
            {heading}
            {id !== "sent" && <span className="count">{nodes.length + resting.length}</span>}
            <ChevronIcon />
            {folded && (
              <span className="marks">
                <Marks nodes={nodes} now={now} />
              </span>
            )}
          </button>
        </h2>
        {id === "sent" && saying !== undefined && (
          <ChangeSent saying={saying} agents={agents} refresh={refresh} />
        )}
        {id === "needsYou" && !folded && (
          <button type="button" className="sweep to-focus" onClick={() => go("/focus")}>
            Focus
          </button>
        )}
        {id === "done" && <Sweep agents={agents} nodes={[...nodes, ...resting]} />}
      </div>
      {!folded &&
        (id === "pinned" ? (
          <Rows
            section={id}
            nodes={pins.nodes}
            selected={selected}
            now={now}
            onLayoutChange={onLayoutChange}
            refresh={refresh}
            listRef={pins.ref}
          />
        ) : (
          <Listed
            section={id}
            nodes={nodes}
            selected={selected}
            now={now}
            onLayoutChange={onLayoutChange}
            refresh={refresh}
          />
        ))}
      {!folded && <Notice problem={pins.problem} />}
      {!folded && resting.length > 0 && (
        <Resting
          id={id}
          nodes={resting}
          under={last && dayOf(lastNews(last), new Date(now))}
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
}: {
  agents: ReadonlyArray<AgentRow>;
  nodes: ReadonlyArray<AgentNode>;
}) {
  const archive = useAskArchive();
  const archivable = nodes.flatMap((node) =>
    canArchive(agents, node.agent.id) ? [node.agent] : [],
  );
  return archivable.length === 0 ? null : (
    <button
      type="button"
      className="sweep"
      onClick={() => archive(archivePlans(agents, archivable))}
    >
      Archive all
    </button>
  );
}

/** What has been quiet in a section, behind one line. */
function useExpansion(
  key: string | undefined,
  selected: string | undefined,
  inside: ReadonlyArray<AgentRow>,
) {
  const [expanded, setExpanded] = useState<boolean | undefined>(() =>
    key === undefined ? undefined : localStorage.getItem(key) === "open",
  );
  if (expanded === undefined && key !== undefined) {
    setExpanded(localStorage.getItem(key) === "open");
  }
  const [closedOn, setClosedOn] = useState<string>();
  if (closedOn !== undefined && closedOn !== selected) {
    setClosedOn(undefined);
  }
  const shows =
    expanded === true || (closedOn !== selected && inside.some((one) => one.id === selected));
  return {
    shows,
    toggle: () => {
      setExpanded(!shows);
      setClosedOn(shows ? selected : undefined);
      if (key !== undefined) {
        localStorage.setItem(key, shows ? "closed" : "open");
      }
    },
  };
}

function Resting({
  id,
  nodes,
  under,
  selected,
  now,
  onLayoutChange,
  refresh,
}: {
  id: SectionName;
  nodes: ReadonlyArray<AgentNode>;
  under: string | undefined;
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
          {nodes.length} inactive
          <ChevronIcon />
        </button>
      </div>
      {shows && (
        <RowsByDay
          section={id}
          nodes={nodes}
          under={under}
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
  retrying: "model unavailable, retrying automatically",
  unread: "unread",
  waiting: "waiting, continues automatically",
  done: "done",
};

const POSES: Record<Exclude<ShownMark, "none" | "working" | "done">, Pose> = {
  needsYou: "asks",
  missed: "asks",
  failed: "failed",
  unread: "news",
  retrying: "retrying",
  waiting: "waiting",
};

/** The mark of a family, where what needs its owner comes first. */
function markIn(node: AgentNode, now: number): ShownMark {
  const mark = signOf(node);
  if (mark !== "needsYou" && mark !== "failed" && needsOwner(node, now)) {
    return "missed";
  }
  return (mark === "none" || mark === "done") && familyOf(node).some(isInMiddle) ? "waiting" : mark;
}

/**
 * The mark of a family; an unread one that goes on by itself shows both. Once the rows below are open and show who is
 * at work, an agent that only waits for them says so.
 */
export function NodeSign({
  node,
  now,
  isOpen = false,
}: {
  node: AgentNode;
  now: number;
  isOpen?: boolean;
}) {
  const family = markIn(node, now);
  const mark = isOpen && family !== "missed" && isWorkBelow(node) ? "waiting" : family;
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
      {mark === "done" ? (
        <DoneIcon />
      ) : mark === "working" ? (
        <BusyCloud />
      ) : (
        <PosingCloud pose={POSES[mark]} />
      )}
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

const FOR_OWNER = ["needsYou", "failed", "missed"] as const satisfies ReadonlyArray<ShownMark>;

/** The mark of what an agent started, in its chat: the cloud there is its own, so theirs show only what is for the owner. */
export function StartedSign({ node, now }: { node: AgentNode; now: number }) {
  const mark = markIn(node, now);
  return mark === "none" || mark === "done" || FOR_OWNER.some((one) => one === mark) ? (
    <MarkSign mark={mark} />
  ) : (
    <span className="sign" data-mark={mark} role="img" aria-label={MARK_WORDS[mark]}>
      <AccountTreeIcon />
    </span>
  );
}

/** As StartedSign, for all of them on one line. */
export function StartedSigns({ nodes, now }: { nodes: ReadonlyArray<AgentNode>; now: number }) {
  const marks = new Set(nodes.map((node) => markIn(node, now)));
  const mark = FOR_OWNER.find((one) => marks.has(one));
  return mark === undefined ? <AccountTreeIcon /> : <MarkSign mark={mark} />;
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

/** The words that each agent in Just sent got. */
const WordsContext = createContext<ReturnType<typeof useWordsSent>>(new Map());

export function useSections(agents: ReadonlyArray<AgentRow> | undefined) {
  const now = useMinute();
  const sections = useMemo(() => sectionsOf(agents ?? [], now), [agents, now]);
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
};

function Rows({
  nodes,
  listRef,
  ...of
}: RowsOf & {
  nodes: ReadonlyArray<AgentNode>;
  /** A list whose rows can be put in another order. */
  listRef?: Ref<HTMLUListElement>;
}) {
  const { swiped, actsOf, changes } = useContext(SwipedContext);
  return (
    <ul ref={listRef} data-reorder={listRef === undefined ? undefined : ""}>
      {nodes.map((node) => (
        <Item
          key={rowIdOf(node.agent.id)}
          node={node}
          {...of}
          swiped={swiped?.id === node.agent.id ? swiped : undefined}
          acts={swiped?.id === node.agent.id ? actsOf(node.agent).length : 0}
          change={changes.get(node.agent.id)}
        />
      ))}
    </ul>
  );
}

/** Rows under the day of each one's last news, as in the Archive. `under` is the heading they follow already. */
function RowsByDay({
  nodes,
  under,
  ...of
}: RowsOf & { nodes: ReadonlyArray<AgentNode>; under?: string | undefined }) {
  const today = new Date(of.now);
  const days = Map.groupBy(nodes, (node) => dayOf(lastNews(node), today));
  return [...days].map(([day, inIt]) => (
    <Fragment key={day}>
      {day !== under && (
        <h3 data-flip-id={`day:${day}`} data-flip-section={of.section}>
          {day}
        </h3>
      )}
      <Rows {...of} nodes={inIt} />
    </Fragment>
  ));
}

/** An agent's row, and those of the agents it started once they are asked for or one of them is open. */
const Item = memo(function Item({
  node,
  isBelow = false,
  swiped,
  change,
  acts,
  ...of
}: RowsOf & {
  node: AgentNode;
  swiped: Swiped | undefined;
  change: Problem | "pending" | undefined;
  acts: number;
}) {
  const { agent, children } = node;
  const { section, selected, now, onLayoutChange } = of;
  const warm = isStarting(agent.id) ? undefined : () => warmStream(agent.id);
  const key = children.length === 0 ? undefined : `started/${markOf(agent.id)}`;
  const below = children.flatMap(familyOf);
  const inPlay = below.filter(isInPlay);

  const { shows: expanded, toggle } = useExpansion(key, selected, below);
  const shows = expanded && (inPlay.length > 0 || below.some((row) => row.id === selected));
  const live: Array<AgentNode> = [];
  const finished: Array<AgentNode> = [];
  if (shows) {
    for (const child of children) {
      (familyOf(child).some(isInPlay) ? live : finished).push(child);
    }
  }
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
        onClickCapture={(event) => {
          if (event.detail !== 0 && rowClosed.byPress) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        style={swiped === undefined ? undefined : actsStyle(acts)}
      >
        {swiped?.id === agent.id && <Behind agent={agent} />}
        <a
          href={`/a/${agent.id}`}
          data-agent={agent.id}
          aria-current={agent.id === selected ? "page" : undefined}
          onPointerDown={warm}
          onPointerEnter={warm}
          onClick={(event) => {
            if (!event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              go(`/a/${agent.id}`, selected !== undefined && !isNarrow());
            }
          }}
        >
          <AgentLine
            node={node}
            now={now}
            isOpen={shows}
            isSent={section === "sent"}
            isDone={section === "done" && !isBelow}
          />
        </a>
        {inPlay.length > 0 && (
          <Started
            below={inPlay}
            isOpen={shows}
            onToggle={() => {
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
});

/** The agents of a family that are over, behind one line, which leads to their page when they are many. */
function Finished({
  nodes,
  parent,
  ...of
}: RowsOf & { nodes: ReadonlyArray<AgentNode>; parent: string }) {
  const all = nodes.flatMap(familyOf);
  const { shows, toggle } = useExpansion(`finished/${markOf(parent)}`, of.selected, all);
  if (all.length > FEW) {
    const open = nodes.filter((node) => familyOf(node).some(({ id }) => id === of.selected));
    return (
      <>
        <div className="resting below">
          <button type="button" onClick={() => go(startedPath(parent))}>
            {all.length} finished
            <ChevronIcon />
          </button>
        </div>
        {open.length > 0 && <Rows {...of} nodes={open} isBelow />}
      </>
    );
  }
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
      {shows && <Rows {...of} nodes={nodes.toSorted(childOrder)} isBelow />}
    </>
  );
}

/** One agent in a line, and below it what it needs its owner for. */
export function AgentLine({
  node,
  now,
  isOpen = false,
  isSent,
  isDone,
}: {
  node: AgentNode;
  now: number;
  /** Whether the rows of the agents it started show below it. */
  isOpen?: boolean;
  isSent: boolean;
  isDone: boolean;
}) {
  const { agent } = node;
  const calls = useContext(CallsContext);
  const isOneProject = useContext(OneProjectContext);
  const got = useContext(WordsContext).get(agent.id);
  const waits = useStartWaits(agent.id);
  const isRefused = waits?.isRefused === true;
  const workspace = useWorkspace();
  const whose = agent.access === undefined ? undefined : nameIn(workspace, agent.owner);
  const { state } = moveOf(agent);
  const asker =
    agent.needsYou === undefined
      ? familyOf(node).find(({ needsYou }) => needsYou !== undefined)
      : undefined;
  const needs = (asker ?? agent).needsYou;
  const missed = needs !== undefined ? undefined : missedIn(node, now);
  const said =
    missed !== undefined
      ? [missedWords(missed, agent, now)]
      : asker === undefined
        ? [calls.get(agent.id) ?? lineOf(agent).join(" · ")]
        : [`${asker.name}: ${calls.get(asker.id) ?? lineOf(asker).join(" · ")}`];
  const isOver = state === "done" || state === "waiting";
  const landed = isOver && missed === undefined ? landedOf(landingsOf(familyOf(node))) : undefined;
  const comesBack = agent.later !== undefined && isBack(agent, familyOf(node), now);
  const goesOn = goesOnWith(node, now);
  const kind = missed !== undefined ? "missed" : agent.retry === undefined ? needs : "retry";
  const news =
    kind !== undefined || agent.unread === true
      ? undefined
      : familyOf(node).find(({ unread }) => unread === true);
  const isJustSent = isSent && got !== undefined;
  const parts =
    isJustSent && kind === undefined
      ? [`${got.state === "created" ? "New: " : ""}“${got.words}”`]
      : [
          ...(waits === undefined ? [] : [isRefused ? `Not sent: ${waits.why}` : waits.why]),
          ...(news === undefined ? [] : [`New from ${news.name}`]),
          ...(comesBack ? ["Back from Later"] : []),
          ...(isRefused ? [] : goesOn === undefined ? said : [goesOn]),
        ];
  const says =
    isJustSent ||
    kind !== undefined ||
    comesBack ||
    news !== undefined ||
    goesOn !== undefined ||
    waits !== undefined;
  const line = says
    ? (news === undefined ? parts : parts.slice(0, 1)).filter(Boolean).join(" · ")
    : isDone
      ? [isOneProject ? undefined : agent.project?.name, ...parts].filter(Boolean).join(" · ")
      : "";
  const title = [agent.name, agent.project?.name, whose, landed?.label, ...parts]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <span className="name" data-unread={isRowUnread(node, now) || undefined} title={title}>
        {agent.name}
      </span>
      {whose !== undefined && (
        <span className="whose">
          <span>{whose}</span>
        </span>
      )}
      {waits !== undefined && !isRefused ? (
        <span className="state quiet">Waiting</span>
      ) : isStarting(agent.id) && !isSpoken(agent.id) && !isRefused ? (
        <span className="state quiet" role="status">
          Sending…
        </span>
      ) : (
        <NodeSign node={node} now={now} isOpen={isOpen} />
      )}
      {line !== "" && (
        <span className="line" data-kind={kind}>
          {line}
        </span>
      )}
    </>
  );
}

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** What a family at rest in the middle of its work goes on with. */
function goesOnWith(node: AgentNode, now: number): string | undefined {
  const agent = familyOf(node).find(isInMiddle);
  if (agent === undefined || markIn(node, now) !== "waiting") {
    return undefined;
  }
  const own = (agent.schedules ?? []).filter((one) => isOwnWork(agent, one));
  const line =
    (agent.watches ?? []).length > 0 || agent.schedules?.some(({ isCommand }) => isCommand)
      ? undefined
      : lookWords(own, now);
  const said = line ?? moveLine(moveOf(agent));
  return agent.id === node.agent.id ? said : `${agent.name}: ${said}`;
}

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
