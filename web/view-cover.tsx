import { createContext, useContext, useLayoutEffect, useState } from "react";
import { onDevice, storeOnDevice } from "./kept.ts";

/** A view whose first drawing will size the chat waits here until it has a size, before the chat is placed. */
export const Sizing = createContext<(() => () => void) | undefined>(undefined);

export function useSizing() {
  const [waiting, setWaiting] = useState(false);
  const [views] = useState(() => {
    let count = 0;
    return {
      hasPending: () => count > 0,
      hold: () => {
        count += 1;
        setWaiting(true);
        return () => {
          count -= 1;
          setWaiting(count > 0);
        };
      },
    };
  });
  return { waiting, views };
}

export function useUnmeasured(isUnknown: boolean) {
  const hold = useContext(Sizing);
  useLayoutEffect(() => (isUnknown ? hold?.() : undefined), [hold, isUnknown]);
}

/** The last height of a view at this width, shared by its code cover and its data cover. */
export function heightFor(key: string, width: number): number | undefined {
  const saved = onDevice<{ width: number; height: number }>(`view-size/${key}`);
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
