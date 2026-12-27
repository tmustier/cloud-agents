import { ArchiveIcon } from "@earendil-works/elanor-icons-react/archive";
import { KeepIcon } from "@earendil-works/elanor-icons-react/keep";
import { KeepOffIcon } from "@earendil-works/elanor-icons-react/keep-off";
import { MarkChatUnreadIcon } from "@earendil-works/elanor-icons-react/mark-chat-unread";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { BarChartIcon } from "@earendil-works/elanor-icons-react/bar-chart";
import { SettingsIcon } from "@earendil-works/elanor-icons-react/settings";
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { isAwaiting, signOf } from "../clients/pi-roam/agent-groups.ts";
import type { ReactNode } from "react";
import type { Mark } from "../clients/pi-roam/agent-groups.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/agent-landing.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { canArchive, familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { moveOf } from "../clients/pi-roam/whose-move.ts";
import { isOff, runWords, toldRun } from "../clients/pi-roam/schedule-label.ts";
import { api } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import { useArchive } from "./away.ts";
import { Questions } from "./questions.tsx";
import type { Approvals } from "./approvals.tsx";
import { markOf } from "./device.ts";
import { useDragNew } from "./drag-new.ts";
import { go, newIn, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { ChevronIcon, DoneIcon, NewIcon, SearchIcon, SendIcon } from "./icons.tsx";
import { fetchAhead } from "./kept.ts";
import { AT_ONCE } from "./next-steps.tsx";
import { Notice } from "./notice.tsx";
import { Notifications } from "./notifications.tsx";
import { openSearch, SearchTrigger } from "./palette.tsx";
import { inProject, keep, projectsIn, sectionsOf } from "./sections.ts";
import type { InProject, Kept, SectionName } from "./sections.ts";
import { startedWords } from "./started.ts";
import { followSwipes } from "./swipe.ts";
import { nameIn, useWorkspace } from "./workspace.ts";

// agent-default (not a user rule): 2026-12-26 — what is over starts folded.
const FOLDED: ReadonlySet<string> = new Set(["archived"]);

// agent-default (not a user rule): 2026-12-26 — how many chats with news are read before they are opened.
const MOST_AHEAD = 4;

// agent-default (not a user rule): 2026-12-26 — how wide each button behind a swiped row is, and how far a row goes to mark it.
const ACT_WIDTH = 84;
// agent-default (not a user rule): 2026-12-26 — how soon after a swiped row closes a press on it opens the agent again.
const CLOSED_MS = 400;

/** The row a finger moved aside, and whether its buttons stay in view. */
type Swiped = { id: string; isOpen: boolean };

type RowAct = { name: string; label: string; run: () => Promise<void> };

const SwipedContext = createContext<{
  swiped: Swiped | undefined;
  actsOf: (agent: AgentRow) => Array<RowAct>;
  markOf: (agent: AgentRow) => RowAct | undefined;
  act: (act: RowAct) => void;
  /** Whether a press on a row is the one that just closed another's buttons. */
  justClosed: () => boolean;
}>({
  swiped: undefined,
  actsOf: () => [],
  markOf: () => undefined,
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

export function AgentList({
  agents,
  approvals,
  problem,
  selected,
  refresh,
}: {
  agents: ReadonlyArray<AgentRow> | undefined;
  approvals: Approvals;
  problem: Problem | undefined;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const sections = useSections(agents, useKept(agents, selected));
  const projects = projectsIn(sections);
  const [picked, setPicked] = useState<{ id: string | undefined }>();
  const project = picked && projects.find(({ id }) => id === picked.id);
  const elsewhere = {
    ...approvals,
    waiting: approvals.waiting.filter((approval) => approval.agentId !== selected),
  };
  const isShown = (node: AgentNode) => project === undefined || inProject(node, project.id);
  const others = sections
    .flatMap(({ nodes, resting }) => [...nodes, ...resting])
    .filter((node) => !isShown(node))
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
  const asking = sections.find(({ name }) => name === "needsYou")?.nodes.length ?? 0;
  const news = (agents ?? [])
    .filter((agent) => agent.unread === true && agent.archivedAt === undefined)
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MOST_AHEAD)
    .map((agent) => agent.id)
    .join(" ");
  useEffect(() => {
    for (const id of news === "" ? [] : news.split(" ")) {
      fetchAhead(id);
    }
  }, [news]);
  const swipes = useRowSwipes(agents ?? [], refresh);
  const start = project === undefined ? "/new" : newIn(project.id);
  const startLabel = project?.id === undefined ? "New agent" : `New agent in ${project.name}`;
  const dragNew = useDragNew(swipes.scroller, () => go(start));
  return (
    <section className="list" aria-label="Agents">
      <header className="bar">
        <h1>{asking === 0 ? "Agents" : `${asking} need${asking === 1 ? "s" : ""} you`}</h1>
        <div className="buttons">
          <button
            type="button"
            className="icon only-narrow"
            aria-label="Search"
            onClick={openSearch}
          >
            <SearchIcon />
          </button>
          <Notifications />
          <button type="button" className="icon" aria-label="Usage" onClick={() => go("/usage")}>
            <BarChartIcon />
          </button>
          <button
            type="button"
            className="icon"
            aria-label="Settings"
            onClick={() => go("/settings")}
          >
            <SettingsIcon />
          </button>
          <button
            type="button"
            className="icon only-wide drags"
            aria-label={startLabel}
            title={`${startLabel}. Drag it onto a project to start one there.`}
            {...dragNew}
          >
            <NewIcon />
          </button>
        </div>
      </header>
      <div className="scroll" ref={swipes.scroller}>
        <SearchTrigger />
        <Projects projects={projects} picked={project} onPick={setPicked} />
        <Notice problem={problem ?? swipes.problem} />
        {agents === undefined && problem === undefined && <p className="quiet pad">Loading…</p>}
        {agents?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
        {!shown.some(({ name }) => name === "needsYou") && (
          <ApprovalCards approvals={cards} agents={agents ?? []} />
        )}
        <SwipedContext value={swipes.context}>
          {shown.map(({ name, heading, nodes, resting }) => (
            <Group
              key={name}
              id={name}
              heading={heading}
              nodes={nodes}
              resting={resting}
              selected={selected}
              refresh={refresh}
              cards={
                name === "needsYou" ? (
                  <ApprovalCards approvals={cards} agents={agents ?? []} />
                ) : undefined
              }
              onCards={onCards}
            />
          ))}
        </SwipedContext>
      </div>
      <button type="button" className="new only-narrow drags" aria-label={startLabel} {...dragNew}>
        <NewIcon />
      </button>
    </section>
  );
}

/** Whether all that a family needs its owner for stands on a card above the list already. */
const isOnlyOnCard = (node: AgentNode, onCards: ReadonlySet<string>): boolean =>
  node.children.length === 0 && node.agent.needsYou === "approval" && onCards.has(node.agent.id);

/** The projects agents are in: pressing one shows only its agents, and a + dragged onto it starts one there. */
function Projects({
  projects,
  picked,
  onPick,
}: {
  projects: ReadonlyArray<InProject>;
  picked: InProject | undefined;
  onPick: (project: { id: string | undefined } | undefined) => void;
}) {
  return projects.length < 2 ? null : (
    <div className="filters" role="group" aria-label="Projects">
      {projects.map(({ id, name, count }) => {
        const isPicked = picked !== undefined && picked.id === id;
        return (
          <button
            key={id ?? "none"}
            type="button"
            data-new={newIn(id)}
            aria-pressed={isPicked}
            onClick={() => onPick(isPicked ? undefined : { id })}
          >
            {name} <span className="count">{count}</span>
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
  const archive = useArchive(refresh);
  const scroller = useRef<HTMLDivElement>(null);
  const [swiped, setSwiped] = useState<Swiped>();
  const { problem, run } = useAction();
  const closedAt = useRef(0);
  const latest = useRef({ agents, swiped });
  useEffect(() => {
    latest.current = { agents, swiped };
  }, [agents, swiped]);

  const context = useMemo(() => {
    const act = ({ run: work }: RowAct) => {
      setSwiped(undefined);
      void run(async () => {
        await work();
        await refresh();
      });
    };
    const actsOf = (agent: AgentRow): Array<RowAct> =>
      agent.access !== undefined
        ? []
        : [
            agent.pinned === true
              ? { name: "pin", label: "Unpin", run: () => api.pin(agent.id, false) }
              : { name: "pin", label: "Pin", run: () => api.pin(agent.id, true) },
            ...(agent.archivedAt !== undefined
              ? [{ name: "archive", label: "Restore", run: () => api.restore(agent.id) }]
              : canArchive(agents, agent.id)
                ? [{ name: "archive", label: "Archive", run: async () => archive([agent]) }]
                : []),
          ];
    const markOf = (agent: AgentRow): RowAct | undefined => {
      if (agent.access !== undefined) {
        return undefined;
      }
      if (agent.unread !== true) {
        return { name: "mark", label: "Unread", run: () => api.seen(agent.id, 0) };
      }
      const through = agent.saidThrough;
      return through === undefined
        ? undefined
        : { name: "mark", label: "Read", run: () => api.seen(agent.id, through) };
    };
    const justClosed = () => Date.now() - closedAt.current < CLOSED_MS;
    return { swiped, actsOf, markOf, act, justClosed };
  }, [agents, swiped, run, refresh, archive]);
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
      start: (target) => target.closest<HTMLElement>("a[data-agent]") ?? undefined,
      goes: (link, by) => {
        const agent = agentOf(link);
        return (
          agent !== undefined &&
          (by < 0 || startOf(link) < 0 || latestContext.current.markOf(agent) !== undefined)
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
        link.style.transition = "none";
        link.style.translate = `${Math.min(Math.max(from + by, most * 1.2), least)}px 0`;
      },
      end: (link, by, isFlick) => {
        const agent = agentOf(link);
        const at = startOf(link) + by;
        link.style.transition = "";
        link.style.translate = "";
        if (agent === undefined) {
          setSwiped(undefined);
          return;
        }
        const { actsOf, markOf, act } = latestContext.current;
        const mark = markOf(agent);
        if (at >= ACT_WIDTH && mark !== undefined) {
          act(mark);
        } else if (at < (-ACT_WIDTH * actsOf(agent).length) / 2 || (isFlick && by < 0)) {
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

  return { scroller, context, problem };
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
          onClick={() => act(one)}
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
        <button key={one.label} type="button" data-kind={one.name} onClick={() => act(one)}>
          {one.label}
        </button>
      ))}
    </div>
  );
}

/** Whether a group is folded, as last left on this device. */
function useFold(id: string): [boolean, (folded: boolean) => void] {
  const key = `folded/${markOf(id)}`;
  const [folded, setFolded] = useState(() => {
    const kept = localStorage.getItem(key);
    return kept === null ? FOLDED.has(id) : kept === "true";
  });
  return [
    folded,
    (next) => {
      setFolded(next);
      localStorage.setItem(key, String(next));
    },
  ];
}

function Group({
  id,
  heading,
  nodes,
  resting,
  selected,
  refresh,
  cards,
  onCards,
}: {
  id: SectionName;
  heading: string;
  /** Approvals to decide on, before the agents. */
  cards: ReactNode;
  /** The agents that those are from. */
  onCards: ReadonlySet<string>;
  nodes: ReadonlyArray<AgentNode>;
  resting: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const [folded, setFolded] = useFold(id);
  return (
    <div className="group" data-section={id}>
      <div className="head">
        <h2>
          <button type="button" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            {folded && <Marks nodes={nodes} />}
            {heading}
            <span className="count">{nodes.length + resting.length}</span>
            <ChevronIcon />
          </button>
        </h2>
        {id === "done" && !folded && <Sweep nodes={[...nodes, ...resting]} refresh={refresh} />}
      </div>
      {!folded && cards}
      {!folded && (
        <Rows
          nodes={nodes.filter((node) => !isOnlyOnCard(node, onCards))}
          selected={selected}
          refresh={refresh}
        />
      )}
      {!folded && resting.length > 0 && (
        <Resting id={id} nodes={resting} selected={selected} refresh={refresh} />
      )}
    </div>
  );
}

/** Archives what a repository has taken as far as it goes. */
function Sweep({
  nodes,
  refresh,
}: {
  nodes: ReadonlyArray<AgentNode>;
  refresh: () => Promise<void>;
}) {
  const archive = useArchive(refresh);
  const landed = nodes.flatMap((node) => (signOf(node) === "done" ? [node.agent] : []));
  return landed.length === 0 ? null : (
    <button type="button" className="sweep" onClick={() => archive(landed)}>
      Archive {landed.length} merged
    </button>
  );
}

/** What has been quiet in a section, behind one line. */
function Resting({
  id,
  nodes,
  selected,
  refresh,
}: {
  id: string;
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const key = `resting/${markOf(id)}`;
  const [isOpen, setOpen] = useState(() => localStorage.getItem(key) === "open");
  const shows = isOpen || nodes.flatMap(familyOf).some((agent) => agent.id === selected);
  return (
    <>
      <div className="resting">
        <button
          type="button"
          aria-expanded={shows}
          onClick={() => {
            setOpen(!shows);
            localStorage.setItem(key, shows ? "closed" : "open");
          }}
        >
          <ChevronIcon />
          {nodes.length} {id === "waiting" ? "later" : "quiet for days"}
        </button>
      </div>
      {shows && <Rows nodes={nodes} selected={selected} refresh={refresh} />}
    </>
  );
}

const MARK_WORDS: Record<Exclude<Mark, "none">, string> = {
  needsYou: "needs you",
  failed: "failed",
  working: "working",
  retrying: "held up by its model, tries again by itself",
  unread: "unread",
  waiting: "waiting, goes on by itself",
  done: "done",
};

/** The mark of a family; an unread one that goes on by itself shows both. */
export function NodeSign({ node }: { node: AgentNode }) {
  const mark = signOf(node);
  return <MarkSign mark={mark} goesOn={mark === "unread" && isAwaiting(node)} />;
}

export function MarkSign({ mark, goesOn = false }: { mark: Mark; goesOn?: boolean }) {
  return mark === "none" ? (
    <span className="sign" />
  ) : (
    <span
      className="sign"
      data-mark={mark}
      data-goes-on={goesOn ? "" : undefined}
      role="img"
      aria-label={goesOn ? `${MARK_WORDS[mark]}, ${MARK_WORDS.waiting}` : MARK_WORDS[mark]}
    >
      {mark === "done" && <DoneIcon />}
      {mark === "needsYou" && "?"}
      {mark === "failed" && "!"}
    </span>
  );
}

/** The marks among `nodes` that a folded group would otherwise hide. */
export function Marks({ nodes }: { nodes: ReadonlyArray<AgentNode> }) {
  const marks = new Set(nodes.map(signOf));
  return (["needsYou", "failed", "working", "retrying", "unread", "waiting"] as const).flatMap(
    (mark) => (marks.has(mark) ? [<MarkSign key={mark} mark={mark} />] : []),
  );
}

/** The section of the agent on screen, as it was when it was opened. */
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
  return kept?.of === selected ? kept?.at : undefined;
}

function useSections(agents: ReadonlyArray<AgentRow> | undefined, kept: Kept | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => sectionsOf(agents ?? [], now, kept), [agents, now, kept]);
}

/** Yes and No under an agent that asks, to answer it without opening it. */
function Answers({ agent, refresh }: { agent: AgentRow; refresh: () => Promise<void> }) {
  const { pending, problem, run } = useAction();
  const tried = useRef<{ text: string; about: number | undefined; key: string }>(undefined);
  const [answered, setAnswered] = useState<number>();
  const about = agent.saidThrough;
  const replies =
    agent.needsYou === "question" && (about === undefined || answered !== about)
      ? (agent.replies ?? []).filter((reply) => AT_ONCE.has(reply))
      : [];
  const say = (text: string) => {
    if (tried.current?.text !== text || tried.current.about !== about) {
      tried.current = { text, about, key: crypto.randomUUID() };
    }
    const { key } = tried.current;
    setAnswered(about);
    void run(async () => {
      try {
        await api.send(agent.id, { text, files: [], steer: false, id: key });
      } catch (error) {
        setAnswered(undefined);
        throw error;
      }
      await refresh();
    });
  };
  if (replies.length === 0 && problem === undefined) {
    return null;
  }
  return (
    <div className="answers">
      {replies.map((reply) => (
        <button
          key={reply}
          type="button"
          className="step"
          disabled={pending}
          onClick={() => say(reply)}
        >
          <SendIcon />
          {reply}
        </button>
      ))}
      <Notice problem={problem} />
    </div>
  );
}

/** The agents `node`'s agent started, behind one line until it is pressed or one of them is open. */
function Started({
  node,
  selected,
  refresh,
}: {
  node: AgentNode;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const key = `started/${markOf(node.agent.id)}`;
  const [isOpen, setOpen] = useState(() => localStorage.getItem(key) === "open");
  const below = node.children.flatMap(familyOf);
  const shows = isOpen || below.some((agent) => agent.id === selected);
  return (
    <>
      <button
        type="button"
        className="started"
        aria-expanded={shows}
        onClick={() => {
          setOpen(!shows);
          localStorage.setItem(key, shows ? "closed" : "open");
        }}
      >
        <ChevronIcon />
        {below.some((agent) => agent.unread === true) && (
          <span className="unread" role="img" aria-label="unread" />
        )}
        {below.some((agent) => agent.status === "running" && agent.retry === undefined) && (
          <span className="working" aria-hidden="true" />
        )}
        {below.some((agent) => agent.retry !== undefined) && <MarkSign mark="retrying" />}
        {startedWords(below)}
      </button>
      {shows && <Rows nodes={node.children} selected={selected} refresh={refresh} isBelow />}
    </>
  );
}

function Rows({
  nodes,
  selected,
  refresh,
  isBelow = false,
}: {
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
  /** Under the agent that started them, which has said what project they are in. */
  isBelow?: boolean;
}) {
  const { swiped, actsOf, justClosed } = useContext(SwipedContext);
  return (
    <ul>
      {nodes.map((node) => (
        <li key={node.agent.id}>
          <div
            className="row"
            data-open={swiped?.id === node.agent.id && swiped.isOpen ? "" : undefined}
            data-acts={actsOf(node.agent).length}
          >
            {swiped?.id === node.agent.id && <Behind agent={node.agent} />}
            <a
              href={`/a/${node.agent.id}`}
              data-agent={node.agent.id}
              aria-current={node.agent.id === selected ? "page" : undefined}
              onClick={(event) => {
                if (justClosed()) {
                  event.preventDefault();
                } else if (!event.metaKey && !event.ctrlKey) {
                  event.preventDefault();
                  go(`/a/${node.agent.id}`, selected !== undefined && window.innerWidth >= 860);
                }
              }}
            >
              <Row node={node} isBelow={isBelow} />
            </a>
            <Under agent={node.agent} />
          </div>
          {(node.agent.asks ?? []).length > 0 ? (
            node.agent.id !== selected && (
              <Questions agent={node.agent} isBrief onAnswered={refresh} />
            )
          ) : (
            <Answers agent={node.agent} refresh={refresh} />
          )}
          {node.children.length > 0 && (
            <Started node={node} selected={selected} refresh={refresh} />
          )}
        </li>
      ))}
    </ul>
  );
}

function kindOf(agent: AgentRow, asker: AgentRow | undefined): string | undefined {
  if (agent.retry !== undefined) {
    return "retry";
  }
  const isAmiss = moveOf(agent).state === "standing" && isOff(agent.schedules ?? [], Date.now());
  return isAmiss ? "amiss" : (asker ?? agent).needsYou;
}

/** One agent: what it asks, does, waits for or came to, and the project it is in. */
function Row({ node, isBelow }: { node: AgentNode; isBelow: boolean }) {
  const { agent } = node;
  const workspace = useWorkspace();
  const whose = agent.access === undefined ? undefined : nameIn(workspace, agent.owner);
  const { state } = moveOf(agent);
  const isOver = state === "done" || state === "waiting";
  const landed = isOver ? landedOf(landingsOf(familyOf(node))) : undefined;
  const asker =
    agent.needsYou === undefined
      ? familyOf(node).find(({ needsYou }) => needsYou !== undefined)
      : undefined;
  const said =
    asker === undefined ? lineOf(agent) : [`${asker.name}: ${lineOf(asker).join(" · ")}`];
  const parts = [
    isBelow ? undefined : agent.project && { name: "project", text: agent.project.name },
    whose === undefined ? undefined : { name: "whose", text: whose },
    landed === undefined ? undefined : { name: "stage", text: landed.label },
    ...said.map((text) => ({ name: undefined, text })),
  ].filter((part) => part !== undefined);
  return (
    <>
      <NodeSign node={node} />
      <span className="name" data-unread={agent.unread}>
        {agent.name}
      </span>
      <span className="state">
        <State agent={agent} />
      </span>
      {parts.length > 0 && (
        <span
          className="line"
          data-kind={kindOf(agent, asker)}
          title={parts.map(({ text }) => text).join(" · ")}
        >
          {parts.map(({ name, text }, index) => (
            <Fragment key={text}>
              {index > 0 && " · "}
              {name === undefined ? text : <span className={name}>{text}</span>}
            </Fragment>
          ))}
        </span>
      )}
    </>
  );
}

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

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

// agent-default (not a user rule): 2026-12-27 — a working agent's row says how long its step takes from here on.
const LONG_STEP_MS = 2 * 60_000;
const isLongAgo = (at: number, now = Date.now()) => now - at >= LONG_STEP_MS;

function State({ agent }: { agent: AgentRow }) {
  const { status, updatedAt } = agent;
  if (status !== "running") {
    const isStanding = moveOf(agent).state === "standing";
    const runs = isStanding ? (agent.schedules ?? []).map(({ last }) => last?.at ?? 0) : [];
    return <time>{ago(Math.max(updatedAt, ...runs))}</time>;
  }
  return !isLongAgo(updatedAt) ? null : (
    <time title="How long its current step has taken">{ago(updatedAt)}</time>
  );
}
