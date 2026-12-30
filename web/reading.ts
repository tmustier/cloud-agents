import { ownerSignal } from "./owner.ts";

const changes = new EventTarget();
const changed = () => changes.dispatchEvent(new Event("change"));
let away = false;
let offline = typeof navigator !== "undefined" && navigator.onLine === false;
let call: AbortSignal | undefined;

if (typeof window !== "undefined" && typeof document !== "undefined") {
  const options = { signal: ownerSignal };
  document.addEventListener("visibilitychange", changed, options);
  const network = (event: Event) => {
    offline = event.type === "offline";
    changed();
  };
  window.addEventListener("offline", network, options);
  window.addEventListener("online", network, options);
  const visit = (event: Event) => {
    away = event.type === "pagehide";
    if (!away) {
      offline = navigator.onLine === false;
    }
    changed();
  };
  window.addEventListener("pagehide", visit, options);
  window.addEventListener("pageshow", visit, options);
}

/** The call needs the chat's answers even in another tab, until its controls lose the microphone. */
export function readDuringCall(signal: AbortSignal): void {
  call = signal;
  signal.addEventListener(
    "abort",
    () => {
      if (call === signal) {
        call = undefined;
        changed();
      }
    },
    { once: true },
  );
  changed();
}

/** Whether to start new work now, including in a hidden tab for the parts a call uses. */
export function isReading(throughCalls = false): boolean {
  return (
    !ownerSignal.aborted &&
    !away &&
    !offline &&
    (document.visibilityState === "visible" || (throughCalls && call !== undefined))
  );
}

/** Starts once per stretch of reading. Aborts and cleans up synchronously on departure, before the browser can freeze the page. */
export function whileReading(
  start: (signal: AbortSignal) => void | (() => void),
  {
    throughCalls = false,
    paused,
  }: { throughCalls?: boolean; paused?: (offline: boolean) => void } = {},
): () => void {
  let active: AbortController | undefined;
  let stoppedOffline: boolean | undefined;
  const stop = () => {
    const before = active;
    active = undefined;
    before?.abort();
  };
  const look = () => {
    if (!isReading(throughCalls)) {
      stop();
      if (stoppedOffline !== offline) {
        stoppedOffline = offline;
        paused?.(offline);
      }
      return;
    }
    if (active !== undefined) {
      return;
    }
    stoppedOffline = undefined;
    active = new AbortController();
    const { signal } = active;
    const clean = start(signal);
    if (clean) {
      if (signal.aborted) {
        clean();
      } else {
        signal.addEventListener("abort", clean, { once: true });
      }
    }
  };
  const close = () => {
    changes.removeEventListener("change", look);
    ownerSignal.removeEventListener("abort", close);
    stop();
  };
  if (!ownerSignal.aborted) {
    changes.addEventListener("change", look);
    ownerSignal.addEventListener("abort", close, { once: true });
    look();
  }
  return close;
}
