import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { costText, countText, percentText } from "./figure-text.ts";
import { go } from "./hooks.ts";
import { cachedShare, tokensOf } from "./usage-model.ts";
import type { Share } from "./usage-model.ts";

function showMoreFigures(table: HTMLTableElement | null) {
  const scroll = table?.parentElement;
  if (!table || !scroll) {
    return;
  }
  const edges = () => {
    const { scrollLeft, scrollWidth, clientWidth } = scroll;
    scroll.toggleAttribute("data-left", scrollLeft > 1);
    scroll.toggleAttribute("data-right", scrollWidth - clientWidth - scrollLeft > 1);
  };
  const observer = new ResizeObserver(edges);
  observer.observe(table);
  observer.observe(scroll);
  scroll.addEventListener("scroll", edges);
  return () => {
    observer.disconnect();
    scroll.removeEventListener("scroll", edges);
  };
}

/** Wide figures scroll without displacing the rest of the page. */
export function Figures({ children, isCover }: { children: ReactNode; isCover?: boolean }) {
  return (
    <div className="used" aria-hidden={isCover}>
      <table ref={showMoreFigures}>{children}</table>
    </div>
  );
}

/** What each of `rows` used of models, named by `nameOf`. */
export function UsageTable({
  title,
  rows,
  nameOf,
  requestsOf,
}: {
  title: string;
  rows: ReadonlyArray<Share>;
  nameOf: (key: string) => ReactNode;
  requestsOf?: (key: string) => number;
}) {
  const total = rows.reduce((sum, { cost }) => sum + cost, 0);
  return (
    <Figures>
      <thead>
        <tr>
          <th scope="col">{title}</th>
          {requestsOf !== undefined && <th scope="col">Requests</th>}
          <th scope="col" className="cached">
            Tokens
          </th>
          <th scope="col" className="cached">
            Cached
          </th>
          {requestsOf === undefined && <th scope="col">Share</th>}
          <th scope="col">API price</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{nameOf(row.key)}</th>
            {requestsOf !== undefined && (
              <td>{requestsOf(row.key) === 0 ? "–" : countText(requestsOf(row.key))}</td>
            )}
            <td className="cached">{countText(tokensOf(row))}</td>
            <td className="cached">{percentText(cachedShare(row))}</td>
            {requestsOf === undefined && (
              <td>{percentText(total === 0 ? undefined : row.cost / total)}</td>
            )}
            <td>{costText(row.cost)}</td>
          </tr>
        ))}
      </tbody>
    </Figures>
  );
}

// agent-default (not a user rule): 2026-12-26 — agents listed before "Show all".
const DEAREST = 10;

/**
 * What each agent's owner started comes to, with the agents it started folded in it until they are asked for. `cells`
 * are the figures of a row, `rest` what no agent had.
 */
export function AgentTable<Row extends { key: string }>({
  columns,
  agents,
  topOf,
  byTop,
  byAgent,
  cells,
  rest,
}: {
  columns: ReadonlyArray<{ name: string; className?: string }>;
  agents: ReadonlyArray<AgentRow>;
  topOf: (id: string) => string;
  /** Of an agent and all below it, the dearest first. */
  byTop: ReadonlyArray<Row>;
  /** Of each agent alone, the dearest first. */
  byAgent: ReadonlyArray<Row>;
  cells: (row: Row) => ReadonlyArray<string>;
  rest?: { name: string; row: Row } | undefined;
}) {
  const [isWhole, setWhole] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const names = useMemo(() => new Map(agents.map(({ id, name }) => [id, name])), [agents]);
  const members = useMemo(() => Map.groupBy(byAgent, ({ key }) => topOf(key)), [byAgent, topOf]);
  const line = (row: Row) =>
    cells(row).map((text, index) => (
      <td key={columns[index]?.name} className={columns[index]?.className}>
        {text}
      </td>
    ));
  const shown = isWhole ? byTop : byTop.slice(0, DEAREST);
  return (
    <>
      <Figures>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            {columns.map(({ name, className }) => (
              <th key={name} scope="col" className={className}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        {shown.map((row) => {
          const own = members.get(row.key) ?? [];
          const others = own.filter(({ key }) => key !== row.key).length;
          const isOpen = open.has(row.key);
          return (
            <tbody key={row.key}>
              <tr>
                <th scope="row">
                  <AgentName id={row.key} name={names.get(row.key)} />
                  {others > 0 && (
                    <button
                      type="button"
                      className="link quiet"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpen((before) => {
                          const after = new Set(before);
                          if (!after.delete(row.key)) {
                            after.add(row.key);
                          }
                          return after;
                        })
                      }
                    >
                      {isOpen ? "Hide" : "With"} {others} {others === 1 ? "agent" : "agents"} it
                      started
                    </button>
                  )}
                </th>
                {line(row)}
              </tr>
              {isOpen &&
                own.map((one) => (
                  <tr key={one.key} className="within">
                    <th scope="row">
                      {one.key === row.key ? (
                        "Itself"
                      ) : (
                        <AgentName id={one.key} name={names.get(one.key)} />
                      )}
                    </th>
                    {line(one)}
                  </tr>
                ))}
            </tbody>
          );
        })}
        {rest !== undefined && (
          <tbody>
            <tr>
              <th scope="row" className="quiet">
                {rest.name}
              </th>
              {line(rest.row)}
            </tr>
          </tbody>
        )}
      </Figures>
      {!isWhole && byTop.length > DEAREST && (
        <button type="button" className="plain" onClick={() => setWhole(true)}>
          Show all {byTop.length} agents
        </button>
      )}
    </>
  );
}

function AgentName({ id, name }: { id: string; name: string | undefined }) {
  return (
    <a
      href={`/a/${id}`}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(`/a/${id}`);
        }
      }}
    >
      {name ?? "Unknown agent"}
    </a>
  );
}
