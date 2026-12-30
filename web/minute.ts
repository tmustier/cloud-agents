import { useSyncExternalStore } from "react";

const minute = 60_000;
let now = Date.now();
const listening = new Set<() => void>();
let timeout: ReturnType<typeof setTimeout> | undefined;

function tick() {
  clearTimeout(timeout);
  if (document.hidden) {
    return;
  }
  now = Date.now();
  timeout = setTimeout(tick, minute - (now % minute));
  for (const tell of listening) {
    tell();
  }
}

function subscribe(tell: () => void) {
  if (listening.size === 0) {
    document.addEventListener("visibilitychange", tick);
    tick();
  }
  listening.add(tell);
  return () => {
    listening.delete(tell);
    if (listening.size === 0) {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", tick);
    }
  };
}

/** One clock for words that change by the minute while the page shows. */
export function useMinute(): number {
  return useSyncExternalStore(subscribe, () => now);
}
