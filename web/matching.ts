import { useEffect, useMemo, useState } from "react";
import { matching, searchText } from "../clients/pi-roam/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Found } from "../src/said.ts";
import { api } from "./api.ts";
import { problemOf } from "./problem.ts";

// agent-default (not a user rule): 2026-12-26 — how long typing rests before what was said is searched.
const REST_MS = 150;
const NOTHING: Array<Found> = [];

type Answer = {
  query: string;
  revision: number | undefined;
  ids: ReadonlySet<string>;
  found: Array<Found>;
  corrected?: string | undefined;
  problem?: string;
};

function localSearch(agents: ReadonlyArray<AgentRow>, query: string) {
  const local: Array<AgentRow> = [];
  let revision: number | undefined;
  if (query !== "") {
    const words = query.toLowerCase().split(/\s+/);
    for (const row of agents) {
      const text = searchText(row);
      let complete = true;
      let missing = 0;
      for (let i = 0; i < words.length; i++) {
        if (!text.includes(words[i] ?? "")) {
          complete = false;
          missing = Math.imul(31, missing) + i + 1;
        }
      }
      if (complete) {
        local.push(row);
      } else if (row.taskVersion !== undefined) {
        revision = (Math.imul(31, revision ?? 0) + row.taskVersion + row.createdAt + missing) | 0;
      }
    }
  }
  return { local, revision };
}

export function useMatching(agents: ReadonlyArray<AgentRow>, query: string, withSaid = false) {
  const [answer, setAnswer] = useState<Answer>();
  const { local, revision } = useMemo(() => localSearch(agents, query), [agents, query]);
  const needed = query !== "" && (withSaid || revision !== undefined);
  useEffect(() => {
    if (!needed) {
      return undefined;
    }
    const request = new AbortController();
    const search = async () => {
      try {
        const tasks = withSaid ? "include" : "only";
        const result = await api.search(query, request.signal, tasks);
        const found = Array.isArray(result) ? result : result.found;
        const ids = Array.isArray(result)
          ? matching(await api.agents(), query).map((row) => row.id)
          : result.ids;
        if (!request.signal.aborted) {
          const corrected = Array.isArray(result) ? undefined : result.corrected;
          setAnswer({ query, revision, ids: new Set(ids), found, corrected });
        }
      } catch (error) {
        if (!request.signal.aborted) {
          const problem = problemOf(error);
          setAnswer({
            query,
            revision,
            ids: new Set(),
            found: NOTHING,
            ...(!problem.isConnection && { problem: problem.text }),
          });
        }
      }
    };
    const rest = setTimeout(() => void search(), REST_MS);
    return () => {
      request.abort();
      clearTimeout(rest);
    };
  }, [needed, query, revision, withSaid]);
  const current =
    needed && answer?.query === query && answer.revision === revision ? answer : undefined;
  const matches = useMemo(() => {
    if (!current?.ids.size) {
      return local.toSorted((a, b) => b.updatedAt - a.updatedAt);
    }
    const localSet = new Set(local);
    const rows = agents.filter(
      (row) =>
        localSet.has(row) ||
        ((row.taskVersion !== undefined || current.corrected !== undefined) &&
          current.ids.has(row.id)),
    );
    return rows.toSorted((a, b) => b.updatedAt - a.updatedAt);
  }, [agents, local, current]);
  return {
    matches,
    pending: needed && current === undefined,
    problem: current?.problem,
    /** What was searched for instead of a query that nothing has. */
    corrected: current?.corrected,
    found: query === "" ? NOTHING : (answer?.found ?? NOTHING),
  };
}
