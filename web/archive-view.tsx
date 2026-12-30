import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { memo, useDeferredValue, useMemo, useState } from "react";
import { useMatching } from "./matching.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { AgentNode } from "../clients/pi-roam/agent-tree.ts";
import { familyOf } from "../clients/pi-roam/agent-tree.ts";
import { AgentLink } from "./agent-link.tsx";
import { useBringBack } from "./away.ts";
import { dayOf } from "./days.ts";
import { ticks } from "./haptics.ts";
import { useAction } from "./hooks.ts";
import { SearchIcon } from "./icons.tsx";
import { PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { archivedAtOf, archivedIn } from "./sections.ts";

// agent-default (not a user rule): 2026-12-29 — how many show before one asks for the rest.
const FIRST = 60;

/** Every thread that was put away, the last one first, to look up or bring back. */
function ArchiveViewScreen({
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
  const query = useDeferredValue(text.trim());
  const { restore } = useBringBack(agents);
  const { matches, pending, problem } = useMatching(agents, query);
  const found = useMemo(() => {
    if (query === "") {
      return nodes;
    }
    const ids = new Set(matches.map(({ id }) => id));
    return nodes.filter((node) => familyOf(node).some(({ id }) => ids.has(id)));
  }, [matches, nodes, query]);
  const shown = showsAll ? found : found.slice(0, FIRST);
  const today = new Date(useMinute());
  const days = Map.groupBy(shown, (node) => dayOf(archivedAtOf(node), today));
  return (
    <section className="chat" aria-label="Archive">
      <PlaceBar title="Archive" needs={needs} isShown={isShown} onMenu={onMenu} />
      <div className="scroll">
        <div className="rows archive">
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
          {problem !== undefined && <p className="quiet">{problem}</p>}
          {found.length === 0 && problem === undefined && (
            <p className="quiet">
              {pending
                ? "Searching…"
                : query === ""
                  ? "Nothing is archived yet."
                  : `Nothing archived matches “${query}”.`}
            </p>
          )}
          {[...days].map(([day, inIt]) => (
            <section key={day}>
              <h2>{day}</h2>
              <ul>
                {inIt.map((node) => (
                  <Archived key={node.agent.id} node={node} restore={restore} refresh={refresh} />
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

export const ArchiveView = deferCovered(
  "archive",
  ArchiveViewScreen,
  (a, b) => !a.isShown && !b.isShown,
);

const Archived = memo(function Archived({
  node: { agent, ...node },
  restore,
  refresh,
}: {
  node: AgentNode;
  restore: (id: string) => Promise<void>;
  refresh: () => Promise<void>;
}) {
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
            await restore(agent.id);
            await refresh();
          })
        }
      >
        <UnarchiveIcon />
      </button>
      <Notice problem={problem} />
    </li>
  );
});
