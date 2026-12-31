/** Samples the layout after resize observers have put things in place, once per rendered frame. */
export function followFrames(
  window: Window,
  selector: string,
  look: (
    entries: ReadonlyArray<IntersectionObserverEntry>,
    now: number,
    left: number,
    top: number,
  ) => void,
): void {
  let at = 0;
  let left = 0;
  let top = 0;
  const report = (entries: ReadonlyArray<IntersectionObserverEntry>) => {
    if (entries.length > 0) {
      look(entries, at, left, top);
    }
  };
  const drawn = new IntersectionObserver(report);
  const step = (now: number) => {
    // IntersectionObserver delivery can lag behind rendering. Drain the last frame before an
    // element crossing the viewport can append another position to the same batch.
    report(drawn.takeRecords());
    drawn.disconnect();
    at = now;
    left = window.visualViewport?.offsetLeft ?? 0;
    top = window.visualViewport?.offsetTop ?? 0;
    for (const one of window.document.querySelectorAll(selector)) {
      drawn.observe(one);
    }
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

/** Starts a fresh motion history when the reader intervenes, including taps outside the page and turning the device. */
export function onReaderInput(window: Window, restart: () => void): void {
  for (const touched of ["pointerdown", "touchstart", "wheel", "popstate", "resize"]) {
    window.addEventListener(touched, restart, { capture: true, passive: true });
  }
  window.navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (
      typeof data === "object" &&
      data !== null &&
      "open" in data &&
      typeof data.open === "string"
    ) {
      restart();
    }
  });
}
