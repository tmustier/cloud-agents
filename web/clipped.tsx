import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

/** Its first lines, and all of it on a press. */
export function Clipped({
  children,
  compact = false,
  onToggle,
}: {
  children: ReactNode;
  compact?: boolean;
  onToggle?: ((isWhole: boolean) => void) | undefined;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [isLong, setLong] = useState(false);
  const [isWhole, setWhole] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || isWhole) {
      return;
    }
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => resized.disconnect();
  }, [isWhole]);
  return (
    <>
      <div
        ref={box}
        className="clipped"
        data-compact={compact ? "" : undefined}
        data-state={isWhole ? "whole" : isLong ? "cut" : "fits"}
      >
        {children}
      </div>
      {isLong && (
        <button
          type="button"
          className="plain"
          onClick={() => {
            const next = !isWhole;
            setWhole(next);
            onToggle?.(next);
          }}
        >
          {isWhole ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}
