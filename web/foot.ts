import { useLayoutEffect } from "react";
import type { RefObject } from "react";

// agent-default (not a user rule): 2027-01-02 — how near its foot a list counts as being there.
const AT_FOOT_PX = 4;

export const footOf = (scroller: HTMLElement): number =>
  scroller.scrollHeight - scroller.clientHeight;

export const isAtFoot = (scroller: HTMLElement): boolean =>
  Math.abs(footOf(scroller) - scroller.scrollTop) <= AT_FOOT_PX;

export function useFoot(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  isOn: boolean,
): void {
  useLayoutEffect(() => {
    const list = scroller.current;
    const inside = content.current;
    if (!isOn || list === null || inside === null) {
      return undefined;
    }
    let stays = true;
    const follow = () => {
      if (stays && !isAtFoot(list)) {
        list.scrollTo({ top: footOf(list), behavior: "instant" });
      }
    };
    const scrolled = () => {
      if (list.clientHeight > 0) {
        stays = isAtFoot(list);
      }
    };
    follow();
    const resized = new ResizeObserver(follow);
    resized.observe(list);
    resized.observe(inside);
    list.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      resized.disconnect();
      list.removeEventListener("scroll", scrolled);
    };
  }, [scroller, content, isOn]);
}
