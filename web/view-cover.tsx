import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";
import { answerOnDevice, storeOnDevice } from "./kept.ts";

/** A view whose first drawing will size the chat waits here until it has a size, before the chat is placed. */
export const Sizing = createContext<(() => () => void) | undefined>(undefined);

// agent-default (not a user rule): 2026-12-30 — how long a chat that could be shown waits for the size of its views, some of which may never come.
const SIZING_MS = 1500;

export type SizingPhase = "idle" | "waiting" | "timed_out";

export function useSizing(isCovered: boolean) {
  const [waiting, setWaiting] = useState(false);
  const [views] = useState(() => {
    let count = 0;
    let phase: SizingPhase = "idle";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    return {
      phase: (): SizingPhase => phase,
      hasPending: () => count > 0 && phase !== "timed_out",
      hold: () => {
        count += 1;
        if (phase === "idle") {
          phase = "waiting";
        }
        if (!disposed) {
          setWaiting(phase !== "timed_out");
        }
        return () => {
          count = Math.max(0, count - 1);
          if (count === 0 && phase === "waiting") {
            phase = "idle";
            clearTimer();
          }
          if (!disposed) {
            setWaiting(count > 0 && phase !== "timed_out");
          }
        };
      },
      limit: () => {
        if (disposed || phase === "timed_out" || timer !== undefined) {
          return;
        }
        timer = setTimeout(() => {
          timer = undefined;
          phase = "timed_out";
          if (!disposed) {
            setWaiting(false);
          }
        }, SIZING_MS);
      },
      dispose: () => {
        disposed = true;
        clearTimer();
      },
    };
  });
  const isHolding = waiting && !isCovered;
  useEffect(() => {
    if (isHolding) {
      views.limit();
    }
  }, [isHolding, views]);
  useEffect(() => () => views.dispose(), [views]);
  return { waiting, views };
}

export function useUnmeasured(isUnknown: boolean) {
  const hold = useContext(Sizing);
  useLayoutEffect(() => (isUnknown ? hold?.() : undefined), [hold, isUnknown]);
}

/** The last height of a view at this width, shared by its code cover and its data cover. */
export function heightFor(key: string, width: number): number | undefined {
  const saved = answerOnDevice<{ width: number; height: number }>(`view-size/${key}`);
  return saved?.width === width && Number.isFinite(saved.height) ? saved.height : undefined;
}

export function rememberHeight(key: string, width: number, height: number) {
  if (width > 0 && height > 0) {
    storeOnDevice(`view-size/${key}`, { width, height });
  }
}

export function ViewCover({ kind, id }: { kind: string; id: string }) {
  const [height] = useState(() => heightFor(id, window.innerWidth));
  useUnmeasured(height === undefined);
  return (
    <div
      className="ghost view-cover"
      data-kind={kind}
      aria-hidden="true"
      style={{ blockSize: height }}
    />
  );
}

export function measureView(node: HTMLElement | null) {
  if (node !== null) {
    const height = node.getBoundingClientRect().height;
    rememberHeight(node.id.slice("view-".length), window.innerWidth, height);
  }
}
