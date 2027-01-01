import { keyboardTop } from "./keyboard-top.ts";

const frame = () => new Promise(requestAnimationFrame);

/** Swipes on whatever is there. The finger can let go, turn back, or be interrupted. */
export async function swipe(
  document: Document,
  window: Window,
  x: number,
  y: number,
  dx: number,
  dy: number,
  ms: number,
  until: "cancel" | "notification" | "return" | "lift",
): Promise<void> {
  delete window.lastPress;
  const height = keyboardTop(window);
  const at = { x: x * window.innerWidth, y: y * height };
  const target = document.elementFromPoint(at.x, at.y);
  if (target === null) {
    return;
  }
  const touch = (kind: string, part: number) => {
    const one = new Touch({
      identifier: 1,
      target,
      clientX: at.x + dx * part,
      clientY: at.y + dy * part,
    });
    target.dispatchEvent(
      new TouchEvent(kind, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: kind === "touchend" || kind === "touchcancel" ? [] : [one],
        changedTouches: [one],
      }),
    );
  };
  const move = async (back: boolean) => {
    const from = performance.now();
    for (let part = 0; part < 1;) {
      await frame();
      part = Math.min((performance.now() - from) / ms, 1);
      touch("touchmove", back ? 1 - part : part);
    }
  };
  touch("touchstart", 0);
  await move(false);
  if (until === "return") {
    await move(true);
  }
  if (until === "notification") {
    window.navigator.serviceWorker?.dispatchEvent(
      new MessageEvent("message", { data: { open: "/a/patches" } }),
    );
    await frame();
    await frame();
  }
  touch(
    until === "lift" || until === "return" ? "touchend" : "touchcancel",
    until === "return" ? 0 : 1,
  );
  // agent-default (not a user rule): 2026-12-30 — what a swipe sets off is seen well within this.
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
}

/** CSS keeps a fully open tray or menu in place, a finger holds an inline offset only while dragging. */
export function leftMoving(document: Document): Array<string> {
  const main = document.querySelector("main");
  if (main === null) {
    return [];
  }
  const moving = [
    ...main.querySelectorAll<HTMLElement>(
      ":scope > :is(.list, .place, .chat, .agent), .row > a[data-agent]",
    ),
  ];
  return [
    ...(main.matches("[data-menu-peek], [data-peek]") ? [main.outerHTML.slice(0, 150)] : []),
    ...moving.flatMap((one) =>
      one.style.translate === ""
        ? []
        : [
            `${document.location.pathname}: ${one.localName}.${one.className} still at ${one.style.translate}`,
          ],
    ),
  ];
}
