import { useCallback, useRef } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { go } from "./hooks.ts";

// agent-default (not a user rule): 2026-12-27 — how far the + moves before it is dragged rather than pressed.
const DRAG_PX = 8;
// agent-default (not a user rule): 2026-12-27 — how near the list's top or bottom a dragged + scrolls it, and how far each frame.
const EDGE_PX = 56;
const EDGE_STEP_PX = 10;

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
 * new agent there starts. A press without a drag still runs `onPress`.
 */
export function useDragNew(scroller: RefObject<HTMLElement | null>, onPress: () => void) {
  const hasDragged = useRef(false);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      const button = event.currentTarget;
      const { pointerId, clientX: fromX, clientY: fromY } = event;
      let at = { x: fromX, y: fromY };
      let isDragging = false;
      let hasLeftEdges = false;
      let over: HTMLElement | undefined;
      let frame = 0;
      hasDragged.current = false;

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
        if (isDragging) {
          // The click that follows the drop is not a press.
          setTimeout(() => {
            hasDragged.current = false;
          });
        }
        if (drops && isDragging && address !== undefined) {
          go(address);
        }
      };
      const move = (moved: PointerEvent) => {
        if (moved.pointerId !== pointerId) {
          return;
        }
        at = { x: moved.clientX, y: moved.clientY };
        if (!isDragging) {
          if (Math.hypot(at.x - fromX, at.y - fromY) < DRAG_PX) {
            return;
          }
          isDragging = true;
          hasDragged.current = true;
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
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, { capture: true });
    },
    [scroller],
  );

  const onClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      if (hasDragged.current) {
        event.preventDefault();
        hasDragged.current = false;
        return;
      }
      onPress();
    },
    [onPress],
  );

  return { onPointerDown, onClick };
}
