import { useEffect, useRef } from "react";
import { ticksDrags } from "./haptics.ts";
import { scrollsFrom } from "./strip-scroll.ts";

/**
 * The left half of what its parent scrolls, for a phone that ticks only for a swipe that starts on a switch. It lies
 * over what is only read, and under what can be pressed or scrolled itself (`.drag-strip` in page.css).
 */
export function DragStrip() {
  const strip = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = strip.current?.parentElement;
    if (strip.current === null || scroller === null || scroller === undefined) {
      return undefined;
    }
    const stopTicks = ticksDrags(surface.current);
    const stopScroll = scrollsFrom(strip.current, scroller);
    return () => {
      stopScroll();
      stopTicks?.();
    };
  }, []);
  return (
    <div ref={strip} className="drag-strip" aria-hidden="true">
      <div>
        <div ref={surface} className="drag-surface" />
      </div>
    </div>
  );
}
