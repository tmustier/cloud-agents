import { BarChartIcon } from "@earendil-works/elanor-icons-react/bar-chart";
import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { SettingsIcon } from "@earendil-works/elanor-icons-react/settings";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { groupsOf, repositoryNames } from "../clients/pi-roam/agent-groups.ts";
import type { AgentGroup } from "../clients/pi-roam/agent-groups.ts";
import { landedOf, landingsOf } from "../clients/pi-roam/agent-landing.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { canArchive, familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { api } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { go, useAction } from "./hooks.ts";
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
  needsYou: "Needs you",
  pinned: "Pinned",
  atWork: "Working",
  repository: "No repository",
  shared: "Shared with you",
  waiting: "Waiting",
  done: "Done",
  older: "Older",
  archived: "Archived",
};

// agent-default (not a user rule): 2026-12-26 — what is over starts folded.
const FOLDED: ReadonlySet<string> = new Set(["older", "archived"]);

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
  const groups = useGroups(agents);
  const names = useMemo(() => repositoryNames(agents ?? []), [agents]);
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
            className="icon only-wide"
            aria-label="New agent"
            onClick={() => go("/new")}
          >
            <NewIcon />
          </button>
        </div>
      </header>
      <div className="scroll" ref={swipes.scroller}>
        <ApprovalCards approvals={elsewhere} agents={agents ?? []} />
        <SearchTrigger />
        <Notice problem={problem ?? swipes.problem} />
        {agents === undefined && problem === undefined && <p className="quiet pad">Loading…</p>}
        {agents?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
        <SwipedContext value={swipes.context}>
          {groups.map(({ kind, repo, nodes }) => (
            <Group
              key={repo ?? kind}
              id={repo ?? kind}
              heading={(repo === undefined ? undefined : names.get(repo)) ?? HEADINGS[kind]}
              title={repo}
              nodes={nodes}
              selected={selected}
              refresh={refresh}
            />
          ))}
        </SwipedContext>
      </div>
      <button
        type="button"
        className="new only-narrow"
        aria-label="New agent"
        onClick={() => go("/new")}
      >
        <NewIcon />
      </button>
    </section>
  );
}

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
  const key = `folded:${id}`;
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
  title,
  nodes,
  selected,
  refresh,
}: {
  id: string;
  heading: string;
  title: string | undefined;
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
  refresh: () => Promise<void>;
}) {
  const [folded, setFolded] = useFold(id);
  const hidesNews = folded && nodes.flatMap(familyOf).some((agent) => agent.unread === true);
  const { pending, problem, run } = useAction();
  const read =
    id === "done"
      ? nodes.filter((node) => !familyOf(node).some((agent) => agent.unread === true))
      : [];
  const archiveRead = async () => {
    for (const { agent } of read) {
      await api.archive(agent.id);
    }
    await refresh();
  };
  return (
    <div className="group">
      <h2>
        <button
          type="button"
          title={title}
          aria-expanded={!folded}
          onClick={() => setFolded(!folded)}
        >
          {hidesNews && <span className="unread" role="img" aria-label="unread" />}
          {heading}
          {folded && <span className="count">{nodes.length}</span>}
          <ChevronIcon />
        </button>
        {read.length > 0 && (
          <button
            type="button"
            className="sweep"
            disabled={pending}
            onClick={() => void run(archiveRead)}
          >
            {read.length === nodes.length ? "Archive all" : `Archive ${read.length} read`}
          </button>
        )}
      </h2>
      <Notice problem={problem} />
      {!folded && <Rows nodes={nodes} selected={selected} refresh={refresh} />}
    </div>
  );
}

function useGroups(agents: ReadonlyArray<AgentRow> | undefined) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => groupsOf(agents ?? [], now), [agents, now]);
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
  const key = `started:${node.agent.id}`;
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
        {below.some((agent) => agent.status === "running") && (
          <span className="working" aria-hidden="true" />
        )}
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
      {agent.unread === true && <span className="unread" role="img" aria-label="unread" />}
      <span className="name">{agent.name}</span>
      <span className="state">
        {landed?.over === true && agent.status !== "running" && (
          <span className="landed" role="img" aria-label="done">
            <DoneIcon />
          </span>
        )}
        <State agent={agent} />
      </span>
      {parts.length > 0 && (
        <span
          className="line"
          data-kind={agent.needsYou}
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

function lineOf({ activity, status, needsYou }: AgentRow): string | undefined {
  if (needsYou === "approval") {
    return "Waits for your approval";
  }
  if (status === "failed") {
    return activity === undefined ? "Failed" : `Failed: ${activity}`;
  }
  return activity;
}

function State({ agent }: { agent: AgentRow }) {
  const { status, schedules = [], watches = [], updatedAt } = agent;
  if (status === "running") {
    return <span className="working" role="img" aria-label="working" />;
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
