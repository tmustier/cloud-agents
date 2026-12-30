/**
 * WebKit's compositor on iOS goes on working for an endless animation that is scrolled out of sight, and rests only
 * once the animation is paused there: in an iPhone simulator a list whose juggling rows were below the fold kept
 * `backboardd` at 9 mW, and at none with those loops paused (`docs/battery/README.md`).
 */
const watcher =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        for (const { target, isIntersecting } of entries) {
          target.toggleAttribute("data-unseen", !isIntersecting);
        }
      });

/** A `ref` for what has loops of its own: marks it `data-unseen` while no part of it shows. */
export function restsUnseen(element: Element | null): (() => void) | undefined {
  if (element === null || watcher === undefined) {
    return undefined;
  }
  watcher.observe(element);
  return () => watcher.unobserve(element);
}
