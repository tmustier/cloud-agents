import { BarChartIcon } from "@earendil-works/elanor-icons-react/bar-chart";
import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { useEffect, useMemo, useRef, useState } from "react";
import { groupsOf, repositoryNames } from "../clients/pi-roam/agent-groups.ts";
import type { AgentGroup } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { familyOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { api } from "./api.ts";
import { ApprovalCards } from "./approvals.tsx";
import type { Approvals } from "./approvals.tsx";
import { go, useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { ChevronIcon, NewIcon, SearchIcon, SendIcon } from "./icons.tsx";
import { fetchAhead } from "./kept.ts";
import { AT_ONCE } from "./next-steps.tsx";
import { Notice } from "./notice.tsx";
import { openSearch, SearchTrigger } from "./palette.tsx";
import { startedWords } from "./started.ts";

const HEADINGS: Record<AgentGroup["kind"], string> = {
  needsYou: "Needs you",
  pinned: "Pinned",
  atWork: "Working",
  repository: "No repository",
  waiting: "Waiting",
  older: "Older",
  archived: "Archived",
};

// agent-default (not a user rule): 2026-12-26 — what is over starts folded.
const FOLDED: ReadonlySet<string> = new Set(["older", "archived"]);

// agent-default (not a user rule): 2026-12-26 — how many chats with news are read before they are opened.
const MOST_AHEAD = 4;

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
          <button type="button" className="icon" aria-label="Usage" onClick={() => go("/usage")}>
            <BarChartIcon />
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
      <div className="scroll">
        <ApprovalCards approvals={elsewhere} agents={agents ?? []} />
        <SearchTrigger />
        <Notice problem={problem} />
        {agents === undefined && problem === undefined && <p className="quiet pad">Loading…</p>}
        {agents?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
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
      </h2>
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
  return (
    <ul>
      {nodes.map((node) => (
        <li key={node.agent.id}>
          <a
            href={`/a/${node.agent.id}`}
            aria-current={node.agent.id === selected ? "page" : undefined}
            onClick={(event) => {
              if (!event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                go(`/a/${node.agent.id}`, selected !== undefined && window.innerWidth >= 860);
              }
            }}
          >
            <Row agent={node.agent} />
          </a>
          <Answers agent={node.agent} refresh={refresh} />
          {node.children.length > 0 && (
            <Started node={node} selected={selected} refresh={refresh} />
          )}
        </li>
      ))}
    </ul>
  );
}

function Row({ agent }: { agent: AgentRow }) {
  const line = lineOf(agent);
  return (
    <>
      {agent.unread === true && <span className="unread" role="img" aria-label="unread" />}
      <span className="name">{agent.name}</span>
      <span className="state">
        <State agent={agent} />
      </span>
      {line !== undefined && (
        <span className="line" data-kind={agent.needsYou} title={line}>
          {line}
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
