import { useCallback, useRef } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { go } from "./hooks.ts";

// agent-default (not a user rule): 2026-12-27 — how far the + moves before it is dragged rather than pressed.
const DRAG_PX = 8;
// agent-default (not a user rule): 2026-12-28 — a thumb slides further than a mouse while it presses.
const DRAG_TOUCH_PX = 28;
// agent-default (not a user rule): 2026-12-28 — how far beside the + a finger may lift and still have pressed it.
const NEAR_PX = 16;
// agent-default (not a user rule): 2026-12-28 — how soon after a press the click that a browser makes of it may come.
const CLICK_MS = 500;
// agent-default (not a user rule): 2026-12-27 — how near the list's top or bottom a dragged + scrolls it, and how far each frame.
const EDGE_PX = 56;
const EDGE_STEP_PX = 10;

/** Whether a point is on `box`, or near enough to be meant for it. */
const isAt = (box: DOMRect, x: number, y: number): boolean =>
  x > box.left - NEAR_PX &&
  x < box.right + NEAR_PX &&
  y > box.top - NEAR_PX &&
  y < box.bottom + NEAR_PX;

/** What a dragged + is over: the nearest element that names, in `data-new`, where a new agent there starts. */
function dropAt(x: number, y: number): HTMLElement | undefined {
  for (const element of document.elementsFromPoint(x, y)) {
    const found = element.closest<HTMLElement>("[data-new]");
    if (found !== null) {
      return found;
    }
  }
  return undefined;
}

/**
 * Lets a + be dragged, with a mouse or a finger, onto a group of the list whose element names in `data-new` where a
 * new agent there starts. A press runs `onPress`, also when the finger slid a little.
 */
export function useDragNew(scroller: RefObject<HTMLElement | null>, onPress: () => void) {
  const settledAt = useRef(-Infinity);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      const button = event.currentTarget;
      const { pointerId, pointerType, clientX: fromX, clientY: fromY } = event;
      const from = button.getBoundingClientRect();
      const dragsFrom = pointerType === "mouse" ? DRAG_PX : DRAG_TOUCH_PX;
      let at = { x: fromX, y: fromY };
      let isDragging = false;
      let hasLeftEdges = false;
      let over: HTMLElement | undefined;
      let frame = 0;

      const mark = (next: HTMLElement | undefined) => {
        if (next !== over) {
          over?.removeAttribute("data-drop");
          next?.setAttribute("data-drop", "");
          over = next;
        }
      };
      const edgeScroll = () => {
        const list = scroller.current;
        if (list !== null) {
          const { top, bottom } = list.getBoundingClientRect();
          const isNearTop = at.y < top + EDGE_PX;
          const isNearBottom = at.y > bottom - EDGE_PX;
          // The + starts at an edge of the list; it scrolls only once it has been away from them.
          hasLeftEdges ||= !isNearTop && !isNearBottom;
          const by = !hasLeftEdges
            ? 0
            : isNearTop
              ? -EDGE_STEP_PX
              : isNearBottom
                ? EDGE_STEP_PX
                : 0;
          if (by !== 0) {
            list.scrollBy(0, by);
            mark(dropAt(at.x, at.y));
          }
        }
        frame = requestAnimationFrame(edgeScroll);
      };
      const finish = (drops: boolean) => {
        layout.removeEventListener("change", resized);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, { capture: true });
        cancelAnimationFrame(frame);
        const address = over?.dataset["new"];
        mark(undefined);
        button.style.translate = "";
        delete button.dataset["dragging"];
        delete document.documentElement.dataset["draggingNew"];
        if (!drops) {
          return;
        }
        if (isDragging && address !== undefined) {
          settledAt.current = performance.now();
          go(address);
        } else if ((isDragging || pointerType !== "mouse") && isAt(from, at.x, at.y)) {
          // A browser makes no click of a touch that slid, so a finger's press is told by where it lifts.
          settledAt.current = performance.now();
          onPress();
        } else if (isDragging) {
          settledAt.current = performance.now();
        }
      };
      const move = (moved: PointerEvent) => {
        if (moved.pointerId !== pointerId) {
          return;
        }
        at = { x: moved.clientX, y: moved.clientY };
        if (!isDragging) {
          if (Math.hypot(at.x - fromX, at.y - fromY) < dragsFrom) {
            return;
          }
          isDragging = true;
          button.dataset["dragging"] = "";
          document.documentElement.dataset["draggingNew"] = "";
          frame = requestAnimationFrame(edgeScroll);
        }
        moved.preventDefault();
        button.style.translate = `${at.x - fromX}px ${at.y - fromY}px`;
        mark(dropAt(at.x, at.y));
      };
      const up = (released: PointerEvent) => {
        if (released.pointerId === pointerId) {
          at = { x: released.clientX, y: released.clientY };
          finish(true);
        }
      };
      const cancel = (cancelled: PointerEvent) => {
        if (cancelled.pointerId === pointerId) {
          finish(false);
        }
      };
      const key = (pressed: KeyboardEvent) => {
        if (pressed.key === "Escape" && isDragging) {
          pressed.preventDefault();
          pressed.stopPropagation();
          finish(false);
        }
      };
      const layout = window.matchMedia("(width < 860px)");
      const resized = () => finish(false);
      layout.addEventListener("change", resized);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, { capture: true });
    },
    [scroller, onPress],
  );

  const onClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (performance.now() - settledAt.current < CLICK_MS) {
        event.preventDefault();
        return;
      }
      onPress();
    },
    [onPress],
  );

  return { onPointerDown, onClick };
}
