import { CalendarMonthIcon } from "@earendil-works/elanor-icons-react/calendar-month";
import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { useEffect, useMemo, useState } from "react";
import { groupsOf, matching } from "../clients/pi-roam/agent-groups.ts";
import type { GroupKey } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { markOf, treeOf } from "../clients/pi-roam/agent-tree.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { go } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { NewIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

const GROUPS: Record<GroupKey, string> = {
  needsYou: "Needs you",
  atWork: "Working",
  today: "Today",
  yesterday: "Yesterday",
  thisWeek: "Last 7 days",
  older: "Older",
};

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
  problem,
  selected,
}: {
  agents: ReadonlyArray<AgentRow> | undefined;
  problem: Problem | undefined;
  selected: string | undefined;
}) {
  const [search, setSearch] = useState("");
  const [archive, setArchive] = useState(false);
  const inUse = useMemo(() => agents?.filter((agent) => agent.archivedAt === undefined), [agents]);
  const archived = useMemo(
    () => agents?.filter((agent) => agent.archivedAt !== undefined) ?? [],
    [agents],
  );
  const groups = useGroups(inUse);
  const query = search.trim();
  return (
    <section className="list" aria-label="Agents">
      <header className="bar">
        <h1>Agents</h1>
        <button type="button" className="icon" aria-label="New agent" onClick={() => go("/new")}>
          <NewIcon />
        </button>
      </header>
      <div className="scroll">
        <input
          className="search"
          type="search"
          placeholder="Search"
          aria-label="Search agents"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
        <Notice problem={problem} />
        {agents === undefined && problem === undefined && <p className="quiet pad">Loading…</p>}
        {query === "" ? (
          <>
            {inUse?.length === 0 && <p className="quiet pad">No agents yet. Start one with +.</p>}
            {groups.map((group) => (
              <div key={group.key} className="group">
                <h2>{GROUPS[group.key]}</h2>
                <Rows nodes={group.nodes} selected={selected} />
              </div>
            ))}
            {archived.length > 0 && (
              <div className="group">
                <button
                  type="button"
                  className="archived"
                  aria-expanded={archive}
                  onClick={() => setArchive(!archive)}
                >
                  Archived ({archived.length})
                </button>
                {archive && <Rows nodes={treeOf(archived)} selected={selected} />}
              </div>
            )}
          </>
        ) : (
          <Found agents={matching(agents ?? [], query)} selected={selected} />
        )}
      </div>
    </section>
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

function Found({ agents, selected }: { agents: Array<AgentRow>; selected: string | undefined }) {
  return agents.length === 0 ? (
    <p className="quiet pad">No agent matches.</p>
  ) : (
    <Rows nodes={agents.map((agent) => ({ agent, children: [] }))} selected={selected} />
  );
}

function Rows({
  nodes,
  selected,
}: {
  nodes: ReadonlyArray<AgentNode>;
  selected: string | undefined;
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
            <span className="name">{node.agent.name}</span>
            <Status node={node} />
          </a>
          {node.children.length > 0 && <Rows nodes={node.children} selected={selected} />}
        </li>
      ))}
    </ul>
  );
}

function Status({ node }: { node: AgentNode }) {
  const mark = markOf(node, false);
  switch (mark.kind) {
    case "running":
      return <span className="working" role="img" aria-label="working" />;
    case "approval":
      return <span className="attention">waiting for approval</span>;
    case "failed":
      return <span className="failed">failed</span>;
    case "watching":
      return (
        <span className="watching" role="img" aria-label="waiting for news from GitHub">
          <VisibilityIcon />
        </span>
      );
    case "scheduled":
      return (
        <span className="watching" role="img" aria-label="has a schedule">
          <CalendarMonthIcon />
        </span>
      );
    default:
      return <time>{ago(node.agent.createdAt)}</time>;
  }
}
