import { BarChartIcon } from "@earendil-works/elanor-icons-react/bar-chart";
import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { SettingsIcon } from "@earendil-works/elanor-icons-react/settings";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { groupsOf, hold, isAwaiting, signOf } from "../clients/pi-roam/agent-groups.ts";
import type { AgentGroup, Held, Mark } from "../clients/pi-roam/agent-groups.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/agent-landing.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { canArchive, familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { api } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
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
import { startedWords } from "./started.ts";
import { followSwipes } from "./swipe.ts";
import { nameIn, useWorkspace } from "./workspace.ts";

const HEADINGS: Record<AgentGroup["kind"], string> = {
  pinned: "Pinned",
  project: "No project",
  shared: "Shared with you",
  archived: "Archived",
};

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
  const groups = useGroups(agents, useHeld(agents, selected));
  const current = groups.flatMap(({ kind, nodes, resting }) =>
    kind === "archived" ? [] : [...nodes, ...resting],
  );
  const [filter, setFilter] = useState<Filter>();
  const shown =
    filter === undefined
      ? groups
      : groups.flatMap((group) => {
          const nodes =
            group.kind === "archived"
              ? []
              : [...group.nodes, ...group.resting].filter((node) => passes(node, filter));
          return nodes.length === 0 ? [] : [{ ...group, nodes, resting: [] }];
        });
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
  const elsewhere = {
    ...approvals,
    waiting: approvals.waiting.filter((approval) => approval.agentId !== selected),
  };
  const swipes = useRowSwipes(agents ?? [], refresh);
  const dragNew = useDragNew(swipes.scroller, startNew);
  return (
    <section className="list" aria-label="Agents">
      <header className="bar">
        <h1>Agents</h1>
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
            aria-label="New agent"
            title="New agent. Drag it onto a project to start one there."
            {...dragNew}
          >
            <NewIcon />
          </button>
        </div>
      </header>
      <div className="scroll" ref={swipes.scroller}>
        <ApprovalCards approvals={elsewhere} agents={agents ?? []} />
        <SearchTrigger />
        <Filters nodes={current} filter={filter} onFilter={setFilter} />
        <Notice problem={problem ?? swipes.problem} />
        {agents === undefined && problem === undefined && <p className="quiet pad">Loading…</p>}
        {agents?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
        <SwipedContext value={swipes.context}>
          {shown.map(({ kind, project, nodes, resting }) => (
            <Group
              key={project?.id ?? kind}
              id={project?.id ?? kind}
              heading={project?.name ?? HEADINGS[kind]}
              start={
                kind === "project"
                  ? {
                      address: newIn(project?.id),
                      label:
                        project === undefined
                          ? "New agent in no project"
                          : `New agent in ${project.name}`,
                    }
                  : undefined
              }
              nodes={nodes}
              resting={resting}
              selected={selected}
              refresh={refresh}
            />
          ))}
        </SwipedContext>
      </div>
      <button type="button" className="new only-narrow drags" aria-label="New agent" {...dragNew}>
        <NewIcon />
      </button>
    </section>
  );
}

const startNew = () => go("/new");

/**
 * Swipes on the list's rows: to the left for a row's buttons, to the right to mark it read or unread. One row at a
 * time; a press anywhere else puts it back.
 */
function useRowSwipes(agents: ReadonlyArray<AgentRow>, refresh: () => Promise<void>) {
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
                ? [{ name: "archive", label: "Archive", run: () => api.archive(agent.id) }]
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
  }, [agents, swiped, run, refresh]);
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
  start,
  nodes,
  resting,
  selected,
  refresh,
}: {
  id: string;
  heading: string;
  /** Where a new agent in this group starts; undefined for a group that is not a place to start one. */
  start: { address: string; label: string } | undefined;
  nodes: ReadonlyArray<AgentNode>;
  resting: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const [folded, setFolded] = useFold(id);
  return (
    <div className="group" data-new={start?.address}>
      <div className="head">
        <h2>
          <button type="button" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            {folded && <Marks nodes={nodes} />}
            {heading}
            {folded && <span className="count">{nodes.length + resting.length}</span>}
            <ChevronIcon />
          </button>
        </h2>
        {start !== undefined && (
          <button
            type="button"
            className="add"
            aria-label={start.label}
            title={start.label}
            onClick={() => go(start.address)}
          >
            <NewIcon />
          </button>
        )}
      </div>
      {!folded && <Rows nodes={nodes} selected={selected} refresh={refresh} />}
      {!folded && resting.length > 0 && (
        <Resting id={id} nodes={resting} selected={selected} refresh={refresh} />
      )}
    </div>
  );
}

/** What is done or quiet in a group, behind one line. */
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
  const { pending, problem, run } = useAction();
  const done = nodes.filter((node) => signOf(node) === "done");
  const archiveDone = async () => {
    for (const { agent } of done) {
      await api.archive(agent.id);
    }
    await refresh();
  };
  const waiting = nodes.filter((node) => signOf(node) === "waiting").length;
  const quiet = nodes.length - done.length - waiting;
  const words = [
    ...(done.length > 0 ? [`${done.length} done`] : []),
    ...(waiting > 0 ? [`${waiting} waiting`] : []),
    ...(quiet > 0 ? [`${quiet} quiet`] : []),
  ].join(" · ");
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
          {words}
        </button>
        {done.length > 0 && (
          <button
            type="button"
            className="sweep"
            disabled={pending}
            onClick={() => void run(archiveDone)}
          >
            Archive done
          </button>
        )}
      </div>
      <Notice problem={problem} />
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

const FILTERS = [
  { name: "needsYou", label: "Needs you" },
  { name: "unread", label: "Unread" },
  { name: "working", label: "Working" },
] as const;

type Filter = (typeof FILTERS)[number]["name"];

function passes(node: AgentNode, filter: Filter): boolean {
  const family = familyOf(node);
  switch (filter) {
    case "needsYou":
      return family.some((agent) => agent.needsYou !== undefined);
    case "unread":
      return family.some((agent) => agent.unread === true);
    case "working":
      return family.some((agent) => agent.status === "running");
  }
}

function Filters({
  nodes,
  filter,
  onFilter,
}: {
  nodes: ReadonlyArray<AgentNode>;
  filter: Filter | undefined;
  onFilter: (filter: Filter | undefined) => void;
}) {
  return (
    <div className="filters">
      {FILTERS.flatMap(({ name, label }) => {
        const count = nodes.filter((node) => passes(node, name)).length;
        return count === 0 && filter !== name
          ? []
          : [
              <button
                key={name}
                type="button"
                aria-pressed={filter === name}
                onClick={() => onFilter(filter === name ? undefined : name)}
              >
                {label} <span className="count">{count}</span>
              </button>,
            ];
      })}
    </div>
  );
}

/** The place of the agent on screen, as it was when it was opened. */
function useHeld(
  agents: ReadonlyArray<AgentRow> | undefined,
  selected: string | undefined,
): Held | undefined {
  const [held, setHeld] = useState<{ of: string | undefined; at: Held | undefined }>();
  if (agents !== undefined && (held === undefined || held.of !== selected)) {
    const at = selected === undefined ? undefined : hold(agents, selected);
    setHeld({ of: selected, at });
    return at;
  }
  return held?.of === selected ? held?.at : undefined;
}

function useGroups(agents: ReadonlyArray<AgentRow> | undefined, held: Held | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => groupsOf(agents ?? [], now, held), [agents, now, held]);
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
      {shows && <Rows nodes={node.children} selected={selected} refresh={refresh} />}
    </>
  );
}

function Rows({
  nodes,
  selected,
  refresh,
}: {
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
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
              <Row node={node} />
            </a>
          </div>
          <Answers agent={node.agent} refresh={refresh} />
          {node.children.length > 0 && (
            <Started node={node} selected={selected} refresh={refresh} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** One agent, with how far its branches and those of the agents below it have got. */
function Row({ node }: { node: AgentNode }) {
  const { agent } = node;
  const workspace = useWorkspace();
  const line = lineOf(agent);
  const whose = agent.access === undefined ? undefined : nameIn(workspace, agent.owner);
  const landed = landedOf(landingsOf(familyOf(node)));
  const parts = [
    whose === undefined ? undefined : { name: "whose", text: whose },
    landed === undefined ? undefined : { name: "stage", text: landed.label },
    line === undefined ? undefined : { name: undefined, text: line },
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
          data-kind={agent.retry === undefined ? agent.needsYou : "retry"}
          title={parts.map(({ text }) => text).join(" · ")}
        >
          {parts.map(({ name, text }, index) => (
            <Fragment key={name ?? "line"}>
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

export function lineOf({ activity, status, needsYou, retry }: AgentRow): string | undefined {
  if (needsYou === "approval") {
    return "Waits for your approval";
  }
  if (retry !== undefined) {
    return `${retry.why}, tries again at ${time.format(retry.at)}`;
  }
  if (status === "failed") {
    return activity === undefined ? "Failed" : `Failed: ${activity}`;
  }
  return activity;
}

function State({ agent }: { agent: AgentRow }) {
  const { status, schedules = [], watches = [], updatedAt } = agent;
  if (status === "running") {
    return null;
  }
  return (
    <>
      {schedules.length > 0 && (
        <span className="watching" role="img" aria-label="has a schedule">
          <CalendarMonthIcon />
        </span>
      )}
      {watches.length > 0 && (
        <span className="watching" role="img" aria-label="watching for news">
          <VisibilityIcon />
        </span>
      )}
      <time>{ago(updatedAt)}</time>
    </>
  );
}
