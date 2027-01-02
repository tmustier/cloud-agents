/**
 * WebKit on iOS holds a tap's click back until every `setTimeout` of up to 400 ms that began as the finger landed has
 * run, in case it shows something on hover. A pointerup cancels the timer, but iOS doesn't always fire one, and then
 * the click waits for the timer, or is replaced by what it showed. WebKit ignores repeating timers, so this uses one: https://github.com/WebKit/WebKit/blob/main/Source/WebCore/page/cocoa/ContentChangeObserver.cpp
 */
export function whenRested(ms: number, rested: () => void): () => void {
  const timer = setInterval(() => {
    clearInterval(timer);
    rested();
  }, ms);
  return () => clearInterval(timer);
}
