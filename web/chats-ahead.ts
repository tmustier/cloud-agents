import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { fetchEachAhead } from "./kept.ts";
import type { Wanted } from "./kept.ts";
import { isStarting } from "./starting.ts";

// agent-default (not a user rule): 2026-12-27 — how many likely-next chats are fetched ahead wherever the list is scrolled.
const MOST_LIKELY = 6;
// agent-default (not a user rule): 2026-12-29 — how long the list is still before the chats on screen are fetched.
const STILL_MS = 150;

function rankOf(agent: AgentRow): number {
  if (agent.needsYou !== undefined) {
    return 0;
  }
  if (agent.unread === true) {
    return 1;
  }
  if (agent.status === "running") {
    return 2;
  }
  return agent.pinned === true ? 3 : 4;
}

/**
 * The chats to have ready: the likeliest next ones, then those on screen. One that is at work changes at every step,
 * so it is fetched once per request rather than at each update until it asks, goes unread or settles.
 */
export function chatsAhead(
  agents: ReadonlyArray<AgentRow>,
  selected: string | undefined,
  onScreen: ReadonlyArray<string>,
): Array<Wanted> {
  const others = agents.filter(({ id }) => id !== selected && !isStarting(id));
  const likely = others
    .filter(({ archivedAt }) => archivedAt === undefined)
    .toSorted((a, b) => rankOf(a) - rankOf(b) || b.updatedAt - a.updatedAt)
    .slice(0, MOST_LIKELY);
  const seen = onScreen.flatMap((id) => {
    const agent = others.find((one) => one.id === id);
    return agent === undefined || likely.includes(agent) ? [] : [agent];
  });
  return [
    ...likely.map(({ id, updatedAt, askedAt, status, needsYou, unread }) => ({
      id,
      updatedAt: status === "running" && needsYou === undefined && !unread ? askedAt : updatedAt,
      isPersisted: true,
    })),
    ...seen.map(({ id, updatedAt, status }) => ({
      id,
      updatedAt: status === "running" ? undefined : updatedAt,
      isPersisted: false,
    })),
  ];
}

/** The agents whose rows are in view, from the top. */
function shownIn(list: HTMLElement): Array<string> {
  const { top, bottom } = list.getBoundingClientRect();
  return [...list.querySelectorAll<HTMLElement>("a[data-agent]")].flatMap((row) => {
    const at = row.getBoundingClientRect();
    const isInView = at.height > 0 && at.bottom > top && at.top < bottom;
    return isInView && row.dataset["agent"] !== undefined ? [row.dataset["agent"]] : [];
  });
}

/** Has chats ready before one of them is opened. */
export function useChatsAhead(
  agents: ReadonlyArray<AgentRow> | undefined,
  selected: string | undefined,
  list: RefObject<HTMLElement | null>,
): void {
  const last = useRef("");
  useEffect(() => {
    if (agents === undefined) {
      fetchEachAhead([]);
      last.current = "";
      return undefined;
    }
    const look = () => {
      const next = chatsAhead(agents, selected, list.current === null ? [] : shownIn(list.current));
      const key = JSON.stringify(next);
      if (key !== last.current) {
        last.current = key;
        fetchEachAhead(next);
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scroller = list.current;
    const wait = () => {
      clearTimeout(timer);
      if (document.hidden) {
        fetchEachAhead([]);
        last.current = "";
      } else {
        timer = setTimeout(look, STILL_MS);
      }
    };
    wait();
    document.addEventListener("visibilitychange", wait);
    // A click can unfold more rows.
    const kinds = ["scroll", "click"];
    for (const kind of kinds) {
      scroller?.addEventListener(kind, wait, { passive: true });
    }
    return () => {
      document.removeEventListener("visibilitychange", wait);
      clearTimeout(timer);
      for (const kind of kinds) {
        scroller?.removeEventListener(kind, wait);
      }
    };
  }, [agents, selected, list]);
}
