const listeners = new Set<{ notify: (now: number) => void }>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  const now = Date.now();
  for (const { notify } of listeners) {
    notify(now);
  }
}

function shown() {
  clearInterval(timer);
  if (!document.hidden) {
    timer = setInterval(tick, 1000);
    tick();
  }
}

/** Runs once a second on the visible page, and immediately when it returns. */
export function onSecond(notify: (now: number) => void): () => void {
  const listener = { notify };
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", shown);
    if (!document.hidden) {
      timer = setInterval(tick, 1000);
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", shown);
    }
  };
}
