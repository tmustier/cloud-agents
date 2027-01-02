import { deferCovered } from "./covered.ts";
import { useMinute } from "./minute.ts";
import { UnarchiveIcon } from "@earendil-works/elanor-icons-react/unarchive";
import { memo, useMemo, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { AgentLink } from "./agent-link.tsx";
import { useBringBack } from "./away.ts";
import { dayOf } from "./days.ts";
import { ticks } from "./haptics.ts";
import { useAction, useNarrow } from "./hooks.ts";
import { PlaceBar } from "./menu.tsx";
import { Notice } from "./notice.tsx";
import { FindButton } from "./palette.tsx";
import { RowLine, StartedCount } from "./row-line.tsx";
import { archivedAtOf, archivedIn } from "./sections.ts";

// agent-default (not a user rule): 2026-12-29 — how many show before one asks for the rest.
const FIRST = 60;

function ArchiveViewScreen({
  agents,
  needs,
  isShown,
  onMenu,
}: {
  agents: ReadonlyArray<AgentRow>;
  needs: number;
  isShown: boolean;
  onMenu: () => void;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const nodes = useMemo(() => archivedIn(agents), [agents]);
  const { restore } = useBringBack(agents);
  const shown = showsAll ? nodes : nodes.slice(0, FIRST);
  const narrow = useNarrow();
  const today = new Date(useMinute());
  const days = Map.groupBy(shown, (node) => dayOf(archivedAtOf(node), today));
  return (
    <section className="chat" aria-label="Archive">
      <PlaceBar title="Archive" needs={needs} isShown={isShown} onMenu={onMenu} />
      <div className="scroll">
        <div className="rows archive">
          {nodes.length === 0 && <p className="quiet">Nothing is archived yet.</p>}
          {[...days].map(([day, inIt]) => (
            <section key={day}>
              <h2>{day}</h2>
              <ul>
                {inIt.map((node) => (
                  <Archived key={node.agent.id} node={node} restore={restore} />
                ))}
              </ul>
            </section>
          ))}
          {shown.length < nodes.length && (
            <button type="button" className="more-archived" onClick={() => setShowsAll(true)}>
              Show {nodes.length - shown.length} more
            </button>
          )}
        </div>
      </div>
      {narrow && <FindButton />}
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
}: {
  node: AgentNode;
  restore: (id: string) => Promise<void>;
}) {
  const { pending, problem, run } = useAction();
  return (
    <li className="archived">
      <AgentLink agent={agent.id} className="archived-link">
        <span className="name">{agent.name}</span>
        <StartedCount count={node.children.length} />
        <RowLine parts={[agent.activity ?? ""]} />
      </AgentLink>
      <button
        ref={ticks}
        type="button"
        className="icon"
        aria-label={`Restore: ${agent.name}`}
        title="Restore"
        disabled={pending}
        onClick={() => void run(() => restore(agent.id))}
      >
        <UnarchiveIcon />
      </button>
      <Notice problem={problem} />
    </li>
  );
});
