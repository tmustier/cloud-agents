import { cloudShows } from "./cloud-acts.ts";

/**
 * WebKit's compositor on iOS goes on working for an endless animation that is out of sight, also once it is paused: in an
 * iPhone simulator a list whose juggling rows were below the fold kept `backboardd` at 9 to 10 mW, and at none when
 * those rows had no animation until they showed (`docs/battery/README.md`).
 */
const watcher =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) {
          target.toggleAttribute("data-seen", isIntersecting);
        }
        if (entries.some((one) => one.isIntersecting && one.target.matches(".busy"))) {
          cloudShows();
        }
      });

/** A `ref` for what has loops of its own: marks it `data-seen` while a part of it shows. */
export function seenWhileInSight(element: Element | null): (() => void) | undefined {
  if (element === null) {
    return undefined;
  }
  if (watcher === undefined) {
    element.setAttribute("data-seen", "");
    return undefined;
  }
  watcher.observe(element);
  return () => watcher.unobserve(element);
}
