import { readingPage } from "../clients/pi-roam/shared/reading-page.ts";
import { ownerSignal } from "./owner.ts";

const page = readingPage(ownerSignal);
const activeCalls = new Set<AbortSignal>();
const calling = () => activeCalls.size > 0;

ownerSignal.addEventListener(
  "abort",
  () => {
    activeCalls.clear();
  },
  { once: true },
);

export function readDuringCall(signal: AbortSignal): void {
  if (signal.aborted || ownerSignal.aborted || activeCalls.has(signal)) {
    return;
  }
  const wasCalling = calling();
  activeCalls.add(signal);
  signal.addEventListener(
    "abort",
    () => {
      if (activeCalls.delete(signal) && !calling()) {
        page.changed();
      }
    },
    { once: true },
  );
  if (!wasCalling) {
    page.changed();
  }
}

export function isReading(throughCalls = false): boolean {
  return page.isReading(throughCalls && calling());
}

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
