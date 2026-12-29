import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { useMemo, useState } from "react";
import { matching } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { familyOf } from "../clients/pi-roam/agent-tree.ts";
import { AgentLink } from "./agent-link.tsx";
import { useBringBack } from "./away.ts";
import { ticks } from "./haptics.ts";
import { useAction } from "./hooks.ts";
import { SearchIcon } from "./icons.tsx";
import { PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { archivedAtOf, archivedIn } from "./sections.ts";

// agent-default (not a user rule): 2026-12-29 — how many show before one asks for the rest.
const FIRST = 60;

const month = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });

function dayOf(at: number, now: Date): string {
  const startOf = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
  return at >= startOf(0)
    ? "Today"
    : at >= startOf(-1)
      ? "Yesterday"
      : at >= startOf(-7)
        ? "Last 7 days"
        : month.format(at);
}

/** Every thread that was put away, the last one first, to look up or bring back. */
export function ArchiveView({
  agents,
  refresh,
  needs,
  isShown,
  onMenu,
}: {
  agents: ReadonlyArray<AgentRow>;
  refresh: () => Promise<void>;
  needs: number;
  isShown: boolean;
  onMenu: () => void;
}) {
  const [text, setText] = useState("");
  const [showsAll, setShowsAll] = useState(false);
  const nodes = useMemo(() => archivedIn(agents), [agents]);
  const query = text.trim();
  const found = useMemo(() => {
    if (query === "") {
      return nodes;
    }
    const ids = new Set(matching(agents, query).map(({ id }) => id));
    return nodes.filter((node) => familyOf(node).some(({ id }) => ids.has(id)));
  }, [agents, nodes, query]);
  const shown = showsAll ? found : found.slice(0, FIRST);
  const days = Map.groupBy(shown, (node) => dayOf(archivedAtOf(node), new Date()));
  return (
    <section className="chat" aria-label="Archive">
      <PlaceBar title="Archive" needs={needs} isShown={isShown} onMenu={onMenu} />
      <div className="scroll">
        <div className="rows scheduled">
          <label className="search-archive">
            <SearchIcon />
            <input
              type="search"
              placeholder="Search the archive"
              aria-label="Search the archive"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {found.length === 0 && (
            <p className="quiet">
              {query === "" ? "Nothing is archived yet." : `Nothing archived matches “${query}”.`}
            </p>
          )}
          {[...days].map(([day, inIt]) => (
            <section key={day}>
              <h2>{day}</h2>
              <ul>
                {inIt.map((node) => (
                  <Archived key={node.agent.id} node={node} agents={agents} refresh={refresh} />
                ))}
              </ul>
            </section>
          ))}
          {shown.length < found.length && (
            <button type="button" className="more-archived" onClick={() => setShowsAll(true)}>
              Show {found.length - shown.length} more
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function Archived({
  node: { agent, ...node },
  agents,
  refresh,
}: {
  node: AgentNode;
  agents: ReadonlyArray<AgentRow>;
  refresh: () => Promise<void>;
}) {
  const bringBack = useBringBack(agents);
  const { pending, problem, run } = useAction();
  const below = node.children.length;
  return (
    <li className="archived">
      <AgentLink agent={agent.id} className="archived-link">
        <span className="name">{agent.name}</span>
        <span className="quiet">
          {[agent.project?.name, agent.activity, ...(below === 0 ? [] : [`${below} started by it`])]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </AgentLink>
      <button
        ref={ticks}
        type="button"
        className="icon"
        aria-label={`Restore: ${agent.name}`}
        title="Restore"
        disabled={pending}
        onClick={() =>
          void run(async () => {
            await bringBack.restore(agent.id);
            await refresh();
          })
        }
      >
        <UnarchiveIcon />
      </button>
      <Notice problem={problem} />
    </li>
  );
}
