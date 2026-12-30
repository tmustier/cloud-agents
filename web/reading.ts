import { readingPage } from "../clients/pi-roam/shared/reading-page.ts";
import { ownerSignal } from "./owner.ts";

const page = readingPage(ownerSignal);
let call: AbortSignal | undefined;
const calling = () => call !== undefined;

/** The call needs the chat's answers even in another tab, until its controls lose the microphone. */
export function readDuringCall(signal: AbortSignal): void {
  if (signal.aborted) {
    return;
  }
  call = signal;
  signal.addEventListener(
    "abort",
    () => {
      if (call === signal) {
        call = undefined;
        page.changed();
      }
    },
    { once: true },
  );
  page.changed();
}

/** Whether to start new work now, including in a hidden tab for the parts a call uses. */
export function isReading(throughCalls = false): boolean {
  return page.isReading(throughCalls && calling());
}

/** Starts once per stretch of reading. Aborts and cleans up synchronously on departure, before the browser can freeze the page. */
export function whileReading(
  start: (signal: AbortSignal) => void | (() => void),
  {
    throughCalls = false,
    paused,
  }: { throughCalls?: boolean; paused?: (offline: boolean) => void } = {},
): () => void {
  return page.whileReading(
    (signal) => {
      const clean = start(signal);
      if (clean) {
        if (signal.aborted) {
          clean();
        } else {
          signal.addEventListener("abort", clean, { once: true });
        }
      }
    },
    throughCalls ? calling : undefined,
    paused,
  );
}
