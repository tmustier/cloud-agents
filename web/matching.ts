import { useEffect, useMemo, useState } from "react";
import { matching, searchText } from "../clients/pi-roam/shared/agent-groups.ts";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { Found } from "../src/said.ts";
import { api } from "./api.ts";
import { problemOf } from "./problem.ts";

// agent-default (not a user rule): 2026-12-26 — how long typing rests before what was said is searched.
const REST_MS = 150;
const NOTHING: ReadonlyArray<Found> = [];

export type SearchQueryKey = {
  readonly query: string;
  readonly revision: string;
  readonly withSaid: boolean;
};

export type SearchQueryState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading"; readonly key: SearchQueryKey }
  | {
      readonly phase: "ready";
      readonly key: SearchQueryKey;
      readonly ids: ReadonlySet<string>;
      readonly found: ReadonlyArray<Found>;
      readonly corrected?: string | undefined;
    }
  | {
      readonly phase: "failed";
      readonly key: SearchQueryKey;
      readonly problem?: string | undefined;
    };

export const IDLE_SEARCH: SearchQueryState = { phase: "idle" };

/** Resolves the active search state scoped to `key`, preventing stale excerpts or errors from leaking across queries. */
export function resolveSearchState(
  state: SearchQueryState,
  key: SearchQueryKey | undefined,
): SearchQueryState {
  if (key === undefined) {
    return IDLE_SEARCH;
  }
  if (state.phase !== "idle" && state.key === key) {
    return state;
  }
  return { phase: "loading", key };
}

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
  const [settled, setSettled] = useState<SearchQueryState>(IDLE_SEARCH);
  const { local, revision } = useMemo(
    () => localSearch(agents, query, withSaid),
    [agents, query, withSaid],
  );
  const key = useMemo<SearchQueryKey | undefined>(
    () => (revision === undefined ? undefined : { query, revision, withSaid }),
    [query, revision, withSaid],
  );
  useEffect(() => {
    if (key === undefined) {
      return undefined;
    }
    const request = new AbortController();
    const search = async () => {
      try {
        const tasks = key.withSaid ? "include" : "only";
        const result = await api.search(key.query, request.signal, tasks);
        const found = Array.isArray(result) ? result : result.found;
        const ids = Array.isArray(result)
          ? matching(await api.agents(), key.query).map((row) => row.id)
          : result.ids;
        if (!request.signal.aborted) {
          const corrected = Array.isArray(result) ? undefined : result.corrected;
          setSettled({ phase: "ready", key, ids: new Set(ids), found, corrected });
        }
      } catch (error) {
        if (!request.signal.aborted) {
          const problem = problemOf(error);
          setSettled({
            phase: "failed",
            key,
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
  }, [key]);
  const state = resolveSearchState(settled, key);
  const ready = state.phase === "ready" ? state : undefined;
  const matches = useMemo(() => {
    const exact =
      ready?.corrected === undefined ? local : localSearch(agents, ready.corrected, false).local;
    if (!ready?.ids.size) {
      return exact.toSorted((a, b) => b.updatedAt - a.updatedAt);
    }
    const localSet = new Set(exact);
    const rows = agents.filter(
      (row) => localSet.has(row) || (row.taskVersion !== undefined && ready.ids.has(row.id)),
    );
    return rows.toSorted((a, b) => b.updatedAt - a.updatedAt);
  }, [agents, local, ready]);
  return {
    state,
    matches,
    pending: state.phase === "loading",
    problem: state.phase === "failed" ? state.problem : undefined,
    /** What was searched for instead of a query that nothing has. */
    corrected: ready?.corrected,
    found: ready?.found ?? NOTHING,
  };
}
