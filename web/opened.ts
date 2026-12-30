import { useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { aheadOf } from "./sections.ts";

const NONE: ReadonlySet<string> = new Set();
// agent-default (not a user rule): 2026-12-30 — how long the page is out of sight, or behind another window, before its person looked away. He agreed to two minutes: 56 of 74 absences that day were shorter.
const AWAY_MS = 2 * 60_000;
// agent-default (not a user rule): 2026-12-30 — until a phone has drawn the page it goes back to, so that rows are seen to leave.
const DRAWN_MS = 400;

/**
 * Calls `onAway` once the person looked away for a while: where they can still see the page, beside the window they
 * work in, or else as they come back.
 */
function whenAway(onAway: () => void): () => void {
  const over = new AbortController();
  const { signal } = over;
  let since: number | undefined;
  let isTold = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number, then: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(then, ms);
  };
  const look = () => {
    if (document.visibilityState === "hidden") {
      return;
    }
    if (document.hasFocus()) {
      // A frame in the page has the focus, whose window doesn't say when it loses it.
      since = Date.now();
      wait(AWAY_MS, look);
    } else {
      isTold = true;
      onAway();
    }
  };
  const leave = () => {
    if (since === undefined) {
      since = Date.now();
      isTold = false;
      wait(AWAY_MS, look);
    }
  };
  const back = () => {
    if (since === undefined) {
      return;
    }
    const isLong = !isTold && Date.now() - since >= AWAY_MS;
    since = undefined;
    clearTimeout(timer);
    if (isLong) {
      wait(DRAWN_MS, onAway);
    }
  };
  window.addEventListener("blur", leave, { signal });
  window.addEventListener("focus", back, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") {
        leave();
        return;
      }
      back();
      if (!document.hasFocus()) {
        leave();
      }
    },
    { signal },
  );
  return () => {
    over.abort();
    clearTimeout(timer);
  };
}

/**
 * The families the person opened before they were done, which stay in Threads until the person looks away: goes to
 * another place that covers the list, or leaves the page for a while. The chat on screen then stays all the same.
 */
export function useOpened(
  agents: ReadonlyArray<AgentRow> | undefined,
  id: string | undefined,
  now: number,
  isInThreads: boolean,
): ReadonlySet<string> {
  const [opened, setOpened] = useState(NONE);
  const ahead =
    agents === undefined || id === undefined || !isInThreads ? undefined : aheadOf(agents, id, now);
  if (!isInThreads && opened.size > 0) {
    setOpened(NONE);
  } else if (ahead !== undefined && !opened.has(ahead.head) && ahead.isAhead) {
    setOpened(new Set([...opened, ahead.head]));
  }
  const onScreen = useRef<string>(undefined);
  useEffect(() => {
    onScreen.current = ahead?.head;
  }, [ahead?.head]);
  useEffect(
    () =>
      whenAway(() =>
        setOpened((before) => {
          const left = [...before].filter((head) => head === onScreen.current);
          return left.length === before.size ? before : new Set(left);
        }),
      ),
    [],
  );
  return opened;
}
