import { useEffect, useRef, useState } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { aheadOf } from "./sections.ts";

const NONE: ReadonlySet<string> = new Set();

/**
 * The families the person opened before they were done, which stay in Threads until the person looks away: goes to
 * another place that covers the list, or puts the page away. The chat on screen then stays all the same.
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
  useEffect(() => {
    const settle = () => {
      if (document.visibilityState === "hidden") {
        setOpened((before) => {
          const left = [...before].filter((head) => head === onScreen.current);
          return left.length === before.size ? before : new Set(left);
        });
      }
    };
    document.addEventListener("visibilitychange", settle);
    return () => document.removeEventListener("visibilitychange", settle);
  }, []);
  return opened;
}
