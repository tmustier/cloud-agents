import { useMinute } from "./minute.ts";
import { memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMatching } from "./matching.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { AgentNode } from "../clients/pi-roam/shared/agent-tree.ts";
import { isJsonObject } from "../src/parse.ts";
import { AgentLink } from "./agent-link.tsx";
import { ago, lineOf, NodeSign } from "./agent-list.tsx";
import { dayOf } from "./days.ts";

import { SearchIcon } from "./icons.tsx";
import { PanelHead } from "./panel.tsx";
import { glideRow } from "./row-glide.ts";
import { byKind, KINDS } from "./started.ts";
import type { StartedKind } from "./started.ts";

const MINUTE = 60_000;

/** How the page was left for one of its agents, kept with its place in the browser's history for the way back. */
type Left = { text: string; kind: StartedKind | undefined; top: number };

function leftBefore(): Left {
  const state: unknown = history.state;
  const left = isJsonObject(state) ? state["started"] : undefined;
  if (!isJsonObject(left)) {
    return { text: "", kind: undefined, top: 0 };
  }
  const { text, kind, top } = left;
  return {
    text: typeof text === "string" ? text : "",
    kind: KINDS.find((one) => one.kind === kind)?.kind,
    top: typeof top === "number" ? top : 0,
  };
}

function keepLeft({ text, kind, top }: Left): void {
  const state: unknown = history.state;
  const others = isJsonObject(state) ? state : {};
  history.replaceState({ ...others, started: { text, kind: kind ?? null, top } }, "");
}

/** Every agent below `of`, to look one up: those that need their owner and those at work first, then the rest by day. */
export const StartedView = memo(function StartedView({
  of,
  agents,
}: {
  of: string;
  agents: ReadonlyArray<AgentRow>;
}) {
  const [before] = useState(leftBefore);
  const [text, setText] = useState(before.text);
  const [picked, setPicked] = useState(before.kind);
  const clock = useMinute();
  const now = clock - (clock % MINUTE);
  const scroller = useRef<HTMLDivElement>(null);
  const isBack = useRef(false);
  const hasAgents = agents.length > 0;
  useLayoutEffect(() => {
    if (hasAgents && !isBack.current && scroller.current !== null) {
      isBack.current = true;
      scroller.current.scrollTop = before.top;
    }
  }, [hasAgents, before]);
  const query = useDeferredValue(text.trim());
  const all = useMemo(() => byKind(agents, now), [agents, now]);
  const { matches, pending, problem } = useMatching(agents, query);
  const kinds = useMemo(
    () => (query === "" ? all : byKind(matches, now)),
    [matches, query, now, all],
  );
  const kind = picked !== undefined && all.has(picked) ? picked : undefined;
  const pick = (next: StartedKind | undefined) => {
    setPicked(next);
    scroller.current?.scrollTo({ top: 0 });
  };
  const count = [...kinds.values()].reduce((sum, nodes) => sum + nodes.length, 0);
  const chip = (name: string, own: StartedKind | undefined, many: number) => (
    <button
      key={name}
      type="button"
      aria-pressed={kind === own}
      onClick={() => pick(kind === own ? undefined : own)}
    >
      {name} <span className="count">{many}</span>
    </button>
  );
  return (
    <section className="started-page" aria-label="Agents">
      <PanelHead title="Agents" />
      <div className="started-find">
        <label className="search-archive">
          <SearchIcon />
          <input
            type="search"
            placeholder="Search these agents"
            aria-label="Search these agents"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              scroller.current?.scrollTo({ top: 0 });
            }}
          />
        </label>
        {all.size > 1 && (
          <div ref={glideRow} className="filters" role="group" aria-label="Show">
            {chip("All", undefined, count)}
            {KINDS.filter((one) => all.has(one.kind)).map((one) =>
              chip(one.heading, one.kind, kinds.get(one.kind)?.length ?? 0),
            )}
          </div>
        )}
      </div>
      <div
        ref={scroller}
        className="scroll"
        onClickCapture={() => keepLeft({ text, kind, top: scroller.current?.scrollTop ?? 0 })}
      >
        {problem !== undefined && <p className="quiet">{problem}</p>}
        {count === 0 && (pending || problem !== undefined) ? (
          pending && <p className="quiet">Searching…</p>
        ) : (
          <Groups of={of} agents={agents} kinds={kinds} kind={kind} query={query} now={now} />
        )}
      </div>
    </section>
  );
});

const Groups = memo(function Groups({
  of,
  agents,
  kinds,
  kind,
  query,
  now,
}: {
  of: string;
  agents: ReadonlyArray<AgentRow>;
  kinds: ReadonlyMap<StartedKind, ReadonlyArray<AgentNode>>;
  kind: StartedKind | undefined;
  query: string;
  now: number;
}) {
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  const own = Map.groupBy(agents, ({ parentId }) => parentId);
  const today = new Date(now);
  const groups = KINDS.filter((one) => kind === undefined || one.kind === kind).flatMap((one) => {
    const nodes = kinds.get(one.kind) ?? [];
    return one.kind === "finished"
      ? [...Map.groupBy(nodes, ({ agent }) => dayOf(agent.updatedAt, today))]
      : nodes.length === 0
        ? []
        : [[one.heading, nodes] as const];
  });
  if (groups.length === 0) {
    return (
      <p className="quiet">
        {query === "" ? "None at the moment." : `None of them matches “${query}”.`}
      </p>
    );
  }
  return groups.map(([heading, nodes]) => (
    <section key={heading} aria-label={heading}>
      <h2>{heading}</h2>
      <ul>
        {nodes.map((node) => {
          const { agent } = node;
          const from = agent.parentId === of ? undefined : names.get(agent.parentId ?? "");
          const below = own.get(agent.id)?.length ?? 0;
          return <StartedRow key={agent.id} agent={agent} from={from} below={below} now={now} />;
        })}
      </ul>
    </section>
  ));
});

const StartedRow = memo(function StartedRow({
  agent,
  from,
  below,
  now,
}: {
  agent: AgentRow;
  from: string | undefined;
  below: number;
  now: number;
}) {
  const leaf = useMemo(() => ({ agent, children: [] }), [agent]);
  return (
    <li>
      <AgentLink agent={agent.id} className="started-row">
        <NodeSign node={leaf} now={now} />
        <span className="name">{agent.name}</span>
        {agent.status !== "running" && <time>{ago(agent.updatedAt, now)}</time>}
        <span className="line">
          {[
            ...lineOf(agent),
            ...(below === 0 ? [] : [below === 1 ? "Started 1 agent" : `Started ${below} agents`]),
          ].join(" · ")}
        </span>
        {from !== undefined && <span className="line">From {from}</span>}
      </AgentLink>
    </li>
  );
});
