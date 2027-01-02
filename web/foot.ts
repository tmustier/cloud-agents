import { useLayoutEffect } from "react";
import type { RefObject } from "react";

// agent-default (not a user rule): 2027-01-02 — how near its foot a list counts as being there.
const AT_FOOT_PX = 4;

export const footOf = (scroller: HTMLElement): number =>
  scroller.scrollHeight - scroller.clientHeight;

export const isAtFoot = (scroller: HTMLElement): boolean =>
  footOf(scroller) - scroller.scrollTop <= AT_FOOT_PX;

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
    let foot = footOf(list);
    const follow = () => {
      foot = footOf(list);
      if (stays && !isAtFoot(list)) {
        list.scrollTo({ top: footOf(list), behavior: "instant" });
      }
    };
    const scrolled = () => {
      // iOS fires scroll for a list whose size just changed, and only then tells ResizeObserver.
      const footNow = footOf(list);
      if (list.clientHeight > 0 && footNow === foot) {
        stays = isAtFoot(list);
      }
      foot = footNow;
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
