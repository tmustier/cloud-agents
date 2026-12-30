import { useEffect, useMemo, useState } from "react";
import { matching, searchText } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Found } from "../src/said.ts";
import { api } from "./api.ts";
import { problemOf } from "./problem.ts";

// agent-default (not a user rule): 2026-12-26 — how long typing rests before what was said is searched.
const REST_MS = 150;
const NOTHING: Array<Found> = [];

type Lookup = { query: string; revision: string; withSaid: boolean };

type Answer = {
  lookup: Lookup;
  ids: ReadonlySet<string>;
  found: Array<Found>;
  corrected?: string | undefined;
  problem?: string;
};

function previewText(row: AgentRow): string {
  // Unicode SpecialCasing: Σ at the cut can become ς instead of σ without the rest of the word.
  if (row.taskVersion === undefined || !/Σ\p{Case_Ignorable}*$/u.test(row.task)) {
    return searchText(row);
  }
  return searchText({ ...row, task: row.task.toLowerCase().replace(/ς\p{Case_Ignorable}*$/u, "") });
}

function localSearch(agents: ReadonlyArray<AgentRow>, query: string, withSaid: boolean) {
  const local: Array<AgentRow> = [];
  const unresolved: Array<[string, number, Array<number>]> = [];
  if (query !== "") {
    const words = query.toLowerCase().split(/\s+/);
    for (const row of agents) {
      const text = previewText(row);
      const missing: Array<number> = [];
      for (const [index, word] of words.entries()) {
        if (!text.includes(word)) {
          missing.push(index);
        }
      }
      if (missing.length === 0) {
        local.push(row);
      } else if (row.taskVersion !== undefined) {
        unresolved.push([row.id, row.taskVersion, missing]);
      }
    }
  }
  const revision =
    query !== "" && (withSaid || unresolved.length > 0)
      ? JSON.stringify([withSaid && local.length > 0, unresolved])
      : undefined;
  return { local, revision };
}

export function useMatching(agents: ReadonlyArray<AgentRow>, query: string, withSaid = false) {
  const [answer, setAnswer] = useState<Answer>();
  const { local, revision } = useMemo(
    () => localSearch(agents, query, withSaid),
    [agents, query, withSaid],
  );
  const lookup = useMemo(
    () => (revision === undefined ? undefined : { query, revision, withSaid }),
    [query, revision, withSaid],
  );
  useEffect(() => {
    if (lookup === undefined) {
      return undefined;
    }
    const request = new AbortController();
    const search = async () => {
      try {
        const { query, withSaid } = lookup;
        const tasks = withSaid ? "include" : "only";
        const result = await api.search(query, request.signal, tasks);
        const found = Array.isArray(result) ? result : result.found;
        const ids = Array.isArray(result)
          ? matching(await api.agents(), query).map((row) => row.id)
          : result.ids;
        if (!request.signal.aborted) {
          const corrected = Array.isArray(result) ? undefined : result.corrected;
          setAnswer({ lookup, ids: new Set(ids), found, corrected });
        }
      } catch (error) {
        if (!request.signal.aborted) {
          const problem = problemOf(error);
          setAnswer({
            lookup,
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
  }, [lookup]);
  const current = answer?.lookup === lookup ? answer : undefined;
  const matches = useMemo(() => {
    const exact =
      current?.corrected === undefined
        ? local
        : localSearch(agents, current.corrected, false).local;
    if (!current?.ids.size) {
      return exact.toSorted((a, b) => b.updatedAt - a.updatedAt);
    }
    const localSet = new Set(exact);
    const rows = agents.filter(
      (row) => localSet.has(row) || (row.taskVersion !== undefined && current.ids.has(row.id)),
    );
    return rows.toSorted((a, b) => b.updatedAt - a.updatedAt);
  }, [agents, local, current]);
  return {
    matches,
    pending: lookup !== undefined && current === undefined,
    problem: current?.problem,
    /** What was searched for instead of a query that nothing has. */
    corrected: current?.corrected,
    found: query === "" ? NOTHING : (answer?.found ?? NOTHING),
  };
}
