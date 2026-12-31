/**
 * Runs `rested` once, `ms` after a finger came down; the answer calls it off.
 *
 * WebKit on iOS holds a tap's click back until every `setTimeout` of up to 400 ms that began as the finger landed has
 * run, in case it shows something to hover. A lift that is heard calls the timer off, but iOS doesn't always tell of
 * one, and then the click waits for it, or gives way to what it showed. It leaves out timers that repeat, so this is
 * one: https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/cocoa/ContentChangeObserver.cpp
 */
export function whenRested(ms: number, rested: () => void): () => void {
  const timer = setInterval(() => {
    clearInterval(timer);
    rested();
  }, ms);
  return () => clearInterval(timer);
}
